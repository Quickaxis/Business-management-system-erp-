import {
  PDFDocument,
  PageSizes,
  rgb,
  StandardFonts,
  type PDFFont,
  type PDFImage,
  type PDFPage,
} from "pdf-lib";
import type { TransactionRecord } from "../../types/workspace.ts";
import {
  amountToIndianWords,
  formatInrForPdf,
  formatVoucherNumber,
  sanitizePdfText,
  type ResolvedVoucherIdentity,
} from "./voucher.ts";

export interface VoucherProofImageInput {
  bytes: Uint8Array;
  mimeType: "image/jpeg" | "image/png";
  fileName: string;
  title?: string;
}

export interface GenerateVoucherPdfInput {
  transaction: Pick<
    TransactionRecord,
    | "id"
    | "workspaceName"
    | "workspaceKind"
    | "personName"
    | "projectName"
    | "direction"
    | "amount"
    | "transactionDate"
    | "purpose"
    | "category"
    | "paymentMethod"
    | "referenceNumber"
    | "status"
    | "notes"
  >;
  identity: ResolvedVoucherIdentity;
  preparedByName: string;
  proofImages?: VoucherProofImageInput[];
}

const A4_WIDTH = PageSizes.A4[0]; // 595.28
const A4_HEIGHT = PageSizes.A4[1]; // 841.89
const MARGIN = 36;
const CONTENT_WIDTH = A4_WIDTH - MARGIN * 2; // 523.28

const COLOR_DARK = rgb(0.06, 0.09, 0.16); // #0F172A
const COLOR_MUTED = rgb(0.39, 0.45, 0.55); // #64748B
const COLOR_BORDER = rgb(0.82, 0.85, 0.89); // #D1D9E3
const COLOR_BORDER_STRONG = rgb(0.58, 0.64, 0.72);
const COLOR_BG_SUBTLE = rgb(0.97, 0.98, 0.99); // #F8FAFC
const COLOR_BG_WARM = rgb(0.99, 0.96, 0.93); // soft warm tint
const COLOR_ACCENT_TERRACOTTA = rgb(0.58, 0.24, 0.16);
const COLOR_ACCENT_NAVY = rgb(0.12, 0.23, 0.37);
const COLOR_WHITE = rgb(1, 1, 1);

function formatVoucherDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10) || "—";
  return new Intl.DateTimeFormat("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(d);
}

function wrapText(
  text: string,
  font: PDFFont,
  fontSize: number,
  maxWidth: number,
): string[] {
  const clean = sanitizePdfText(text);
  if (!clean) return [];

  const paragraphs = clean.split(/\r?\n/);
  const lines: string[] = [];

  for (const para of paragraphs) {
    const trimmedPara = para.trim();
    if (!trimmedPara) {
      lines.push("");
      continue;
    }

    const words = trimmedPara.split(/\s+/);
    let currentLine = "";

    for (const word of words) {
      const candidate = currentLine ? `${currentLine} ${word}` : word;
      if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
        currentLine = candidate;
      } else {
        if (currentLine) lines.push(currentLine);
        if (font.widthOfTextAtSize(word, fontSize) <= maxWidth) {
          currentLine = word;
        } else {
          // Break single oversized token safely
          let chunk = "";
          for (const ch of word) {
            const nextChunk = chunk + ch;
            if (font.widthOfTextAtSize(nextChunk, fontSize) <= maxWidth) {
              chunk = nextChunk;
            } else {
              if (chunk) lines.push(chunk);
              chunk = ch;
            }
          }
          currentLine = chunk;
        }
      }
    }
    if (currentLine) lines.push(currentLine);
  }

  return lines;
}

function decodeBase64DataUrl(dataUrl: string): {
  mime: "image/png" | "image/jpeg";
  bytes: Uint8Array;
} | null {
  const match = dataUrl.match(
    /^data:(image\/(?:png|jpeg|jpg));base64,([A-Za-z0-9+/=]+)$/,
  );
  if (!match) return null;
  const rawMime = match[1];
  const base64 = match[2];
  const mime = rawMime === "image/png" ? "image/png" : "image/jpeg";

  if (typeof Buffer !== "undefined") {
    return { mime, bytes: new Uint8Array(Buffer.from(base64, "base64")) };
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return { mime, bytes };
}

function drawRightAlignedText(
  page: PDFPage,
  text: string,
  rightX: number,
  y: number,
  font: PDFFont,
  size: number,
  color = COLOR_DARK,
) {
  const safe = sanitizePdfText(text);
  const width = font.widthOfTextAtSize(safe, size);
  page.drawText(safe, { x: rightX - width, y, font, size, color });
}

function drawFooter(
  page: PDFPage,
  fontRegular: PDFFont,
  voucherNo: string,
  txId: string,
  pageNumber: number,
  totalPages: number,
) {
  const footerY = 26;
  page.drawLine({
    start: { x: MARGIN, y: footerY + 12 },
    end: { x: A4_WIDTH - MARGIN, y: footerY + 12 },
    thickness: 0.6,
    color: COLOR_BORDER,
  });

  page.drawText(
    sanitizePdfText(
      `Business OS  |  Expense Payment Voucher (Not a Tax Invoice)  |  ${voucherNo}  |  Ref: ${txId}`,
    ),
    {
      x: MARGIN,
      y: footerY,
      font: fontRegular,
      size: 7.5,
      color: COLOR_MUTED,
    },
  );
  drawRightAlignedText(
    page,
    `Page ${pageNumber} of ${totalPages}`,
    A4_WIDTH - MARGIN,
    footerY,
    fontRegular,
    7.5,
    COLOR_MUTED,
  );
}

async function embedImageSafely(
  pdfDoc: PDFDocument,
  bytes: Uint8Array,
  mimeType: "image/jpeg" | "image/png",
): Promise<PDFImage> {
  return mimeType === "image/png"
    ? pdfDoc.embedPng(bytes)
    : pdfDoc.embedJpg(bytes);
}

/**
 * Generates an A4 Expense Payment Voucher PDF (Page 1) plus optional
 * Payment Proof / Supporting Document pages (Page 2+) preserving original image aspect ratios.
 */
export async function generatePaymentVoucherPdfBytes(
  input: GenerateVoucherPdfInput,
): Promise<{
  bytes: Uint8Array;
  voucherNumber: string;
  pageCount: number;
}> {
  if (input.transaction.direction !== "out") {
    throw new Error(
      "Payment Voucher PDF generation is only supported for Money Out transactions.",
    );
  }

  const pdfDoc = await PDFDocument.create();
  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const voucherNumber = formatVoucherNumber(
    input.transaction.id,
    input.transaction.transactionDate,
  );
  const txDateLabel = formatVoucherDate(input.transaction.transactionDate);
  const amountFormatted = formatInrForPdf(input.transaction.amount);
  const amountWords = amountToIndianWords(input.transaction.amount);

  const page1 = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);

  // Subtle top corporate accent bar
  page1.drawRectangle({
    x: 0,
    y: A4_HEIGHT - 8,
    width: A4_WIDTH,
    height: 8,
    color: COLOR_ACCENT_NAVY,
  });

  // Top Header Band background
  const headerBottomY = A4_HEIGHT - 148;
  page1.drawRectangle({
    x: MARGIN,
    y: headerBottomY,
    width: CONTENT_WIDTH,
    height: 118,
    color: COLOR_BG_SUBTLE,
    borderColor: COLOR_BORDER,
    borderWidth: 0.9,
  });

  // Embed optional Company Logo (only for Company Voucher with uploaded logo)
  let identityTextLeftX = MARGIN + 16;
  const headerTopY = A4_HEIGHT - 44;

  if (input.identity.mode === "company" && input.identity.logoDataUrl) {
    const decoded = decodeBase64DataUrl(input.identity.logoDataUrl);
    if (decoded) {
      try {
        const logoImg = await embedImageSafely(
          pdfDoc,
          decoded.bytes,
          decoded.mime,
        );
        const maxLogoW = 54;
        const maxLogoH = 54;
        const scale = Math.min(
          maxLogoW / logoImg.width,
          maxLogoH / logoImg.height,
        );
        const drawW = logoImg.width * scale;
        const drawH = logoImg.height * scale;
        const boxX = MARGIN + 14;
        const boxY = headerTopY - maxLogoH + 4;
        page1.drawRectangle({
          x: boxX,
          y: boxY,
          width: maxLogoW,
          height: maxLogoH,
          color: COLOR_WHITE,
          borderColor: COLOR_BORDER,
          borderWidth: 0.6,
        });
        page1.drawImage(logoImg, {
          x: boxX + (maxLogoW - drawW) / 2,
          y: boxY + (maxLogoH - drawH) / 2,
          width: drawW,
          height: drawH,
        });
        identityTextLeftX = boxX + maxLogoW + 12;
      } catch {
        // Ignore corrupt logo gracefully without blocking voucher generation
      }
    }
  }

  // Left Header: Company or Personal Identity
  const leftMaxWidth = 305 - (identityTextLeftX - (MARGIN + 16));
  let leftY = headerTopY;

  const titleLines = wrapText(
    input.identity.headerTitle,
    fontBold,
    13.5,
    leftMaxWidth,
  ).slice(0, 2);
  for (const line of titleLines) {
    page1.drawText(line, {
      x: identityTextLeftX,
      y: leftY,
      font: fontBold,
      size: 13.5,
      color: COLOR_DARK,
    });
    leftY -= 16;
  }

  if (input.identity.subtitle) {
    page1.drawText(sanitizePdfText(input.identity.subtitle), {
      x: identityTextLeftX,
      y: leftY,
      font: fontRegular,
      size: 8.5,
      color: COLOR_MUTED,
    });
    leftY -= 12;
  }

  if (input.identity.address) {
    const addrLines = wrapText(
      input.identity.address,
      fontRegular,
      8.5,
      leftMaxWidth,
    ).slice(0, 2);
    for (const line of addrLines) {
      page1.drawText(line, {
        x: identityTextLeftX,
        y: leftY,
        font: fontRegular,
        size: 8.5,
        color: COLOR_MUTED,
      });
      leftY -= 11;
    }
  }

  const contactParts = [
    input.identity.phone ? `Ph: ${input.identity.phone}` : null,
    input.identity.email ? input.identity.email : null,
  ].filter(Boolean);
  if (contactParts.length > 0) {
    const contactLines = wrapText(
      contactParts.join("  |  "),
      fontRegular,
      8.5,
      leftMaxWidth,
    ).slice(0, 1);
    for (const line of contactLines) {
      page1.drawText(line, {
        x: identityTextLeftX,
        y: leftY,
        font: fontRegular,
        size: 8.5,
        color: COLOR_MUTED,
      });
      leftY -= 11;
    }
  }

  if (input.identity.mode === "company" && input.identity.gstin) {
    page1.drawText(sanitizePdfText(`GSTIN: ${input.identity.gstin}`), {
      x: identityTextLeftX,
      y: leftY,
      font: fontBold,
      size: 8.5,
      color: COLOR_ACCENT_NAVY,
    });
  }

  // Right Header: PAYMENT VOUCHER + metadata
  const rightX = A4_WIDTH - MARGIN - 16;
  drawRightAlignedText(
    page1,
    "PAYMENT VOUCHER",
    rightX,
    A4_HEIGHT - 48,
    fontBold,
    15,
    COLOR_ACCENT_NAVY,
  );
  drawRightAlignedText(
    page1,
    "EXPENSE PAYMENT VOUCHER (NON-INVOICE)",
    rightX,
    A4_HEIGHT - 63,
    fontBold,
    7.5,
    COLOR_ACCENT_TERRACOTTA,
  );

  drawRightAlignedText(
    page1,
    `Voucher No: ${voucherNumber}`,
    rightX,
    A4_HEIGHT - 84,
    fontBold,
    9.5,
    COLOR_DARK,
  );
  drawRightAlignedText(
    page1,
    `Date: ${txDateLabel}`,
    rightX,
    A4_HEIGHT - 99,
    fontRegular,
    9,
    COLOR_DARK,
  );
  drawRightAlignedText(
    page1,
    `Status: ${input.transaction.status.replace(/_/g, " ").toUpperCase()}`,
    rightX,
    A4_HEIGHT - 114,
    fontRegular,
    8.5,
    COLOR_MUTED,
  );

  // Prominent Paid To + Amount Highlight Box
  let cursorY = headerBottomY - 16;
  const highlightBoxHeight = 76;
  const highlightBoxBottomY = cursorY - highlightBoxHeight;

  page1.drawRectangle({
    x: MARGIN,
    y: highlightBoxBottomY,
    width: CONTENT_WIDTH,
    height: highlightBoxHeight,
    color: COLOR_WHITE,
    borderColor: COLOR_BORDER_STRONG,
    borderWidth: 1,
  });

  // Right Amount panel inside highlight box
  const amountPanelW = 205;
  const amountPanelX = A4_WIDTH - MARGIN - amountPanelW;
  page1.drawRectangle({
    x: amountPanelX,
    y: highlightBoxBottomY,
    width: amountPanelW,
    height: highlightBoxHeight,
    color: COLOR_BG_WARM,
    borderColor: COLOR_BORDER_STRONG,
    borderWidth: 1,
  });

  page1.drawText("PAID TO (BENEFICIARY)", {
    x: MARGIN + 14,
    y: cursorY - 18,
    font: fontBold,
    size: 7.5,
    color: COLOR_MUTED,
  });

  const payeeName =
    input.transaction.personName?.trim() || "General Expense (Unlinked Payee)";
  const payeeLines = wrapText(
    payeeName,
    fontBold,
    12.5,
    amountPanelX - MARGIN - 28,
  ).slice(0, 2);
  let payeeY = cursorY - 36;
  for (const line of payeeLines) {
    page1.drawText(line, {
      x: MARGIN + 14,
      y: payeeY,
      font: fontBold,
      size: 12.5,
      color: COLOR_DARK,
    });
    payeeY -= 15;
  }

  drawRightAlignedText(
    page1,
    "AMOUNT PAID (INR)",
    A4_WIDTH - MARGIN - 14,
    cursorY - 18,
    fontBold,
    7.5,
    COLOR_ACCENT_TERRACOTTA,
  );
  drawRightAlignedText(
    page1,
    amountFormatted,
    A4_WIDTH - MARGIN - 14,
    cursorY - 46,
    fontBold,
    18,
    COLOR_DARK,
  );

  // Amount in Words bar
  cursorY = highlightBoxBottomY - 10;
  const wordsLines = wrapText(
    `Amount in Words: ${amountWords}`,
    fontBold,
    9,
    CONTENT_WIDTH - 24,
  );
  const wordsBoxHeight = Math.max(28, wordsLines.length * 13 + 14);
  const wordsBoxBottomY = cursorY - wordsBoxHeight;

  page1.drawRectangle({
    x: MARGIN,
    y: wordsBoxBottomY,
    width: CONTENT_WIDTH,
    height: wordsBoxHeight,
    color: COLOR_BG_SUBTLE,
    borderColor: COLOR_BORDER,
    borderWidth: 0.8,
  });

  let wordsTextY = cursorY - 17;
  for (const line of wordsLines) {
    page1.drawText(line, {
      x: MARGIN + 12,
      y: wordsTextY,
      font: fontBold,
      size: 9,
      color: COLOR_DARK,
    });
    wordsTextY -= 13;
  }

  // Particulars Table
  cursorY = wordsBoxBottomY - 18;
  page1.drawText("PAYMENT PARTICULARS", {
    x: MARGIN,
    y: cursorY,
    font: fontBold,
    size: 9,
    color: COLOR_ACCENT_NAVY,
  });
  cursorY -= 8;

  const rows: { label: string; value: string }[] = [
    {
      label: "Payment Method",
      value: input.transaction.paymentMethod.replace(/_/g, " ").toUpperCase(),
    },
    {
      label: "Transaction Reference",
      value: input.transaction.referenceNumber?.trim() || "Not specified",
    },
    {
      label: "Expense Category",
      value: input.transaction.category || "General",
    },
    {
      label: "Ledger Scope",
      value: `${input.transaction.workspaceName} (${
        input.transaction.workspaceKind === "personal" ? "Personal" : "Company"
      })`,
    },
  ];

  if (input.transaction.projectName?.trim()) {
    rows.push({
      label: "Related Project",
      value: input.transaction.projectName.trim(),
    });
  }

  rows.push({
    label: "Purpose / Description",
    value: input.transaction.purpose,
  });

  if (input.transaction.notes?.trim()) {
    rows.push({
      label: "Additional Notes",
      value: input.transaction.notes.trim(),
    });
  }

  const labelColW = 148;
  const valueColW = CONTENT_WIDTH - labelColW - 24;

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const wrappedVal = wrapText(row.value, fontRegular, 9.5, valueColW);
    const lineCount = Math.max(1, wrappedVal.length);
    const rowHeight = Math.max(26, lineCount * 13 + 12);
    const rowBottomY = cursorY - rowHeight;

    page1.drawRectangle({
      x: MARGIN,
      y: rowBottomY,
      width: CONTENT_WIDTH,
      height: rowHeight,
      color: i % 2 === 0 ? COLOR_WHITE : COLOR_BG_SUBTLE,
      borderColor: COLOR_BORDER,
      borderWidth: 0.7,
    });

    page1.drawLine({
      start: { x: MARGIN + labelColW, y: rowBottomY },
      end: { x: MARGIN + labelColW, y: cursorY },
      thickness: 0.6,
      color: COLOR_BORDER,
    });

    page1.drawText(sanitizePdfText(row.label), {
      x: MARGIN + 10,
      y: cursorY - 16,
      font: fontBold,
      size: 8.5,
      color: COLOR_MUTED,
    });

    let valY = cursorY - 16;
    for (const line of wrappedVal) {
      page1.drawText(line, {
        x: MARGIN + labelColW + 10,
        y: valY,
        font: fontRegular,
        size: 9.5,
        color: COLOR_DARK,
      });
      valY -= 13;
    }

    cursorY = rowBottomY;
  }

  // Signature / Approval Block (fixed near lower area, always above footer)
  const sigTopY = Math.min(cursorY - 26, 178);
  const sigHeight = 82;
  const sigBottomY = Math.max(66, sigTopY - sigHeight);
  const colGap = 12;
  const sigBoxW = (CONTENT_WIDTH - colGap * 2) / 3;

  const sigPanels = [
    {
      heading: "PREPARED BY",
      sub: sanitizePdfText(input.preparedByName || "Owner"),
      foot: `Date: ${txDateLabel}`,
    },
    {
      heading: "APPROVED / VERIFIED BY",
      sub: "",
      foot: "Authorized Signatory",
    },
    {
      heading: "RECEIVER / PAYEE",
      sub: "",
      foot: "Signature & Date",
    },
  ];

  sigPanels.forEach((panel, idx) => {
    const bx = MARGIN + idx * (sigBoxW + colGap);
    page1.drawRectangle({
      x: bx,
      y: sigBottomY,
      width: sigBoxW,
      height: sigHeight,
      color: COLOR_WHITE,
      borderColor: COLOR_BORDER,
      borderWidth: 0.8,
    });

    page1.drawText(panel.heading, {
      x: bx + 10,
      y: sigBottomY + sigHeight - 16,
      font: fontBold,
      size: 7.5,
      color: COLOR_MUTED,
    });

    if (panel.sub) {
      const subLines = wrapText(panel.sub, fontBold, 9, sigBoxW - 20).slice(
        0,
        2,
      );
      let sy = sigBottomY + sigHeight - 36;
      for (const line of subLines) {
        page1.drawText(line, {
          x: bx + 10,
          y: sy,
          font: fontBold,
          size: 9,
          color: COLOR_DARK,
        });
        sy -= 12;
      }
    }

    page1.drawLine({
      start: { x: bx + 10, y: sigBottomY + 20 },
      end: { x: bx + sigBoxW - 10, y: sigBottomY + 20 },
      thickness: 0.6,
      color: COLOR_BORDER_STRONG,
    });

    page1.drawText(panel.foot, {
      x: bx + 10,
      y: sigBottomY + 8,
      font: fontRegular,
      size: 7.5,
      color: COLOR_MUTED,
    });
  });

  // Page 2+ — Payment Proof / Supporting Document (ONLY when image proofs exist)
  const proofImages = input.proofImages ?? [];
  if (proofImages.length > 0) {
    const embeddedProofs: {
      img: PDFImage;
      fileName: string;
      title?: string;
    }[] = [];

    for (const proof of proofImages) {
      const img = await embedImageSafely(pdfDoc, proof.bytes, proof.mimeType);
      embeddedProofs.push({
        img,
        fileName: proof.fileName,
        title: proof.title,
      });
    }

    for (let start = 0; start < embeddedProofs.length; start += 2) {
      const batch = embeddedProofs.slice(start, start + 2);
      const proofPage = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);

      proofPage.drawRectangle({
        x: 0,
        y: A4_HEIGHT - 8,
        width: A4_WIDTH,
        height: 8,
        color: COLOR_ACCENT_NAVY,
      });

      // Proof page header
      const pHeaderBottom = A4_HEIGHT - 86;
      proofPage.drawRectangle({
        x: MARGIN,
        y: pHeaderBottom,
        width: CONTENT_WIDTH,
        height: 56,
        color: COLOR_BG_SUBTLE,
        borderColor: COLOR_BORDER,
        borderWidth: 0.8,
      });

      proofPage.drawText("Payment Proof / Supporting Document", {
        x: MARGIN + 14,
        y: A4_HEIGHT - 52,
        font: fontBold,
        size: 13,
        color: COLOR_ACCENT_NAVY,
      });
      proofPage.drawText(
        sanitizePdfText(
          `${input.identity.headerTitle}  |  Paid to ${payeeName}  |  ${amountFormatted}`,
        ),
        {
          x: MARGIN + 14,
          y: A4_HEIGHT - 70,
          font: fontRegular,
          size: 8.5,
          color: COLOR_MUTED,
        },
      );
      drawRightAlignedText(
        proofPage,
        `Voucher: ${voucherNumber}`,
        A4_WIDTH - MARGIN - 14,
        A4_HEIGHT - 52,
        fontBold,
        9.5,
        COLOR_DARK,
      );
      drawRightAlignedText(
        proofPage,
        `Date: ${txDateLabel}`,
        A4_WIDTH - MARGIN - 14,
        A4_HEIGHT - 69,
        fontRegular,
        8.5,
        COLOR_MUTED,
      );

      const areaTopY = pHeaderBottom - 16;
      const areaBottomY = 54;
      const areaHeight = areaTopY - areaBottomY;

      if (batch.length === 1) {
        const item = batch[0];
        const frameH = areaHeight;
        const frameW = CONTENT_WIDTH;
        const captionH = 22;
        const maxImgW = frameW - 24;
        const maxImgH = frameH - captionH - 24;
        const scale = Math.min(
          maxImgW / item.img.width,
          maxImgH / item.img.height,
        );
        const drawW = item.img.width * scale;
        const drawH = item.img.height * scale;

        proofPage.drawRectangle({
          x: MARGIN,
          y: areaBottomY,
          width: frameW,
          height: frameH,
          color: COLOR_WHITE,
          borderColor: COLOR_BORDER,
          borderWidth: 0.8,
        });

        proofPage.drawImage(item.img, {
          x: MARGIN + (frameW - drawW) / 2,
          y: areaBottomY + captionH + 12 + (maxImgH - drawH) / 2,
          width: drawW,
          height: drawH,
        });

        proofPage.drawText(
          sanitizePdfText(
            `Attachment ${start + 1}: ${item.title || item.fileName}`,
          ),
          {
            x: MARGIN + 12,
            y: areaBottomY + 10,
            font: fontBold,
            size: 8.5,
            color: COLOR_MUTED,
          },
        );
      } else {
        const bothPortrait =
          batch[0].img.height >= batch[0].img.width &&
          batch[1].img.height >= batch[1].img.width;

        if (bothPortrait) {
          // Side-by-side layout preserves full height of tall mobile UPI screenshots
          const gap = 14;
          const colW = (CONTENT_WIDTH - gap) / 2;
          const captionH = 22;
          const maxImgW = colW - 18;
          const maxImgH = areaHeight - captionH - 20;

          batch.forEach((item, idx) => {
            const boxX = MARGIN + idx * (colW + gap);
            const scale = Math.min(
              maxImgW / item.img.width,
              maxImgH / item.img.height,
            );
            const drawW = item.img.width * scale;
            const drawH = item.img.height * scale;

            proofPage.drawRectangle({
              x: boxX,
              y: areaBottomY,
              width: colW,
              height: areaHeight,
              color: COLOR_WHITE,
              borderColor: COLOR_BORDER,
              borderWidth: 0.8,
            });

            proofPage.drawImage(item.img, {
              x: boxX + (colW - drawW) / 2,
              y: areaBottomY + captionH + 10 + (maxImgH - drawH) / 2,
              width: drawW,
              height: drawH,
            });

            const captionLines = wrapText(
              `Attachment ${start + idx + 1}: ${item.title || item.fileName}`,
              fontBold,
              8,
              colW - 20,
            ).slice(0, 1);
            if (captionLines[0]) {
              proofPage.drawText(captionLines[0], {
                x: boxX + 10,
                y: areaBottomY + 9,
                font: fontBold,
                size: 8,
                color: COLOR_MUTED,
              });
            }
          });
        } else {
          // Stacked vertical layout for landscape / receipt screenshots
          const gap = 14;
          const rowH = (areaHeight - gap) / 2;
          const captionH = 22;
          const maxImgW = CONTENT_WIDTH - 24;
          const maxImgH = rowH - captionH - 18;

          batch.forEach((item, idx) => {
            const boxY = areaTopY - rowH - idx * (rowH + gap);
            const scale = Math.min(
              maxImgW / item.img.width,
              maxImgH / item.img.height,
            );
            const drawW = item.img.width * scale;
            const drawH = item.img.height * scale;

            proofPage.drawRectangle({
              x: MARGIN,
              y: boxY,
              width: CONTENT_WIDTH,
              height: rowH,
              color: COLOR_WHITE,
              borderColor: COLOR_BORDER,
              borderWidth: 0.8,
            });

            proofPage.drawImage(item.img, {
              x: MARGIN + (CONTENT_WIDTH - drawW) / 2,
              y: boxY + captionH + 9 + (maxImgH - drawH) / 2,
              width: drawW,
              height: drawH,
            });

            proofPage.drawText(
              sanitizePdfText(
                `Attachment ${start + idx + 1}: ${item.title || item.fileName}`,
              ),
              {
                x: MARGIN + 12,
                y: boxY + 9,
                font: fontBold,
                size: 8.5,
                color: COLOR_MUTED,
              },
            );
          });
        }
      }
    }
  }

  // Stamp final page numbers in footer of every page
  const allPages = pdfDoc.getPages();
  const totalPages = allPages.length;
  allPages.forEach((p, idx) => {
    drawFooter(
      p,
      fontRegular,
      voucherNumber,
      input.transaction.id,
      idx + 1,
      totalPages,
    );
  });

  const bytes = await pdfDoc.save();
  return {
    bytes,
    voucherNumber,
    pageCount: totalPages,
  };
}

