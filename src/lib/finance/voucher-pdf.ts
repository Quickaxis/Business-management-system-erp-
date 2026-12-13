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
import { parsePaymentDateTime } from "../date/payment-datetime.ts";
import {
  amountToIndianWords,
  formatInrForPdf,
  formatReceiptNumber,
  formatVoucherNumber,
  sanitizePdfText,
  type ResolvedVoucherIdentity,
} from "./voucher.ts";
import { resolveTransactionDisplay } from "./transaction-display.ts";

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
const MARGIN = 40;
const CONTENT_WIDTH = A4_WIDTH - MARGIN * 2; // 515.28

const COLOR_ACCENT = rgb(0.24, 0.27, 0.85); // Subtle BizFlow indigo
const COLOR_DARK = rgb(0.08, 0.1, 0.16); // #141A29
const COLOR_MUTED = rgb(0.42, 0.46, 0.54); // #6B758A
const COLOR_BORDER = rgb(0.87, 0.89, 0.93); // #DEE3ED
const COLOR_BG_SUBTLE = rgb(0.97, 0.975, 0.99); // #F7F8FC
const COLOR_GREEN = rgb(0.08, 0.48, 0.28);
const COLOR_RED = rgb(0.7, 0.16, 0.18);
const COLOR_WHITE = rgb(1, 1, 1);

function getInitials(name: string): string {
  const words = sanitizePdfText(name)
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return "BF";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0] ?? ""}${words[1][0] ?? ""}`.toUpperCase();
}

export function formatTransactionStatusForPdf(
  status: string | null | undefined,
  direction: "in" | "out",
): string | null {
  const normalized = status?.trim().toLowerCase();
  if (!normalized) return direction === "in" ? "RECEIVED" : "PAID";
  if (normalized === "pending") return "Pending";
  if (normalized === "cancelled") return "Cancelled";
  if (
    normalized === "recorded" ||
    normalized === "settled" ||
    normalized === "completed" ||
    normalized === "proof_attached" ||
    normalized === "reconciled"
  ) {
    return direction === "in" ? "RECEIVED" : "PAID";
  }
  return normalized
    .replace(/_/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function parseStructuredNotesForPdf(notes: string | null | undefined): {
  ownAccount: string | null;
  partyUpi: string | null;
  appOrBank: string | null;
  remainingNotes: string | null;
} {
  if (!notes?.trim()) {
    return {
      ownAccount: null,
      partyUpi: null,
      appOrBank: null,
      remainingNotes: null,
    };
  }
  const segments = notes
    .split(/\s*(?:\||\n|·)\s*/)
    .map((s) => s.trim())
    .filter(Boolean);

  let ownAccount: string | null = null;
  let partyUpi: string | null = null;
  let appName: string | null = null;
  let bankName: string | null = null;
  const leftover: string[] = [];

  for (const seg of segments) {
    if (/^Account:\s*/i.test(seg)) {
      ownAccount = seg.replace(/^Account:\s*/i, "").trim();
    } else if (/^(?:Party|Receiver|Sender)\s+UPI:\s*/i.test(seg)) {
      partyUpi = seg.replace(/^(?:Party|Receiver|Sender)\s+UPI:\s*/i, "").trim();
    } else if (/^App:\s*/i.test(seg)) {
      appName = seg.replace(/^App:\s*/i, "").trim();
    } else if (/^Bank:\s*/i.test(seg)) {
      bankName = seg.replace(/^Bank:\s*/i, "").trim();
    } else if (/^(?:Txn ID|Time):\s*/i.test(seg)) {
      // Surfaced in dedicated metadata rows
    } else {
      leftover.push(seg);
    }
  }

  const appOrBank = [appName, bankName].filter(Boolean).join(" / ") || null;
  return {
    ownAccount,
    partyUpi,
    appOrBank,
    remainingNotes: leftover.length > 0 ? leftover.join(" · ") : null,
  };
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
  color: ReturnType<typeof rgb>,
) {
  const clean = sanitizePdfText(text);
  const width = font.widthOfTextAtSize(clean, size);
  page.drawText(clean, {
    x: rightX - width,
    y,
    font,
    size,
    color,
  });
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

async function generateBrandedPaymentPdfBytes(
  input: GenerateVoucherPdfInput,
  expectedDirection: "in" | "out",
): Promise<{
  bytes: Uint8Array;
  documentNumber: string;
  pageCount: number;
}> {
  const isMoneyIn = expectedDirection === "in";
  if (input.transaction.direction !== expectedDirection) {
    throw new Error(
      isMoneyIn
        ? "Payment Receipt PDF generation is only supported for Money In transactions."
        : "Payment Receipt PDF generation is only supported for Money Out transactions.",
    );
  }

  const pdfDoc = await PDFDocument.create();
  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const documentNumber = isMoneyIn
    ? formatReceiptNumber(input.transaction.id, input.transaction.transactionDate)
    : formatVoucherNumber(input.transaction.id, input.transaction.transactionDate);
  const parsedDateTime = parsePaymentDateTime(
    input.transaction.transactionDate,
    input.transaction.notes,
  );
  const txDateTimeLabel = parsedDateTime.dateTimeLabel;
  const amountFormatted = formatInrForPdf(input.transaction.amount);
  const amountWords = amountToIndianWords(input.transaction.amount);
  const statusLabel = formatTransactionStatusForPdf(
    input.transaction.status,
    expectedDirection,
  );
  const noteMeta = parseStructuredNotesForPdf(input.transaction.notes);

  const page1 = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);
  page1.drawRectangle({
    x: 0,
    y: 0,
    width: A4_WIDTH,
    height: A4_HEIGHT,
    color: COLOR_WHITE,
  });

  // Subtle top accent bar
  page1.drawRectangle({
    x: 0,
    y: A4_HEIGHT - 5,
    width: A4_WIDTH,
    height: 5,
    color: COLOR_ACCENT,
  });

  // -------------------------------------------------------------------------
  // 1. CLEAN HEADER (Subtle BizFlow/Workspace Branding + PAYMENT RECEIPT)
  // -------------------------------------------------------------------------
  const headerTopY = A4_HEIGHT - 32;
  const logoSize = 36;
  const logoY = headerTopY - logoSize;
  let logoDrawn = false;

  if (input.identity.mode === "company" && input.identity.logoDataUrl) {
    const decoded = decodeBase64DataUrl(input.identity.logoDataUrl);
    if (decoded) {
      try {
        const logoImg = await embedImageSafely(
          pdfDoc,
          decoded.bytes,
          decoded.mime,
        );
        const scale = Math.min(
          logoSize / logoImg.width,
          logoSize / logoImg.height,
        );
        const drawW = logoImg.width * scale;
        const drawH = logoImg.height * scale;
        page1.drawRectangle({
          x: MARGIN,
          y: logoY,
          width: logoSize,
          height: logoSize,
          color: COLOR_WHITE,
          borderColor: COLOR_BORDER,
          borderWidth: 0.7,
        });
        page1.drawImage(logoImg, {
          x: MARGIN + (logoSize - drawW) / 2,
          y: logoY + (logoSize - drawH) / 2,
          width: drawW,
          height: drawH,
        });
        logoDrawn = true;
      } catch {
        logoDrawn = false;
      }
    }
  }

  if (!logoDrawn) {
    const initials = getInitials(input.identity.headerTitle);
    page1.drawRectangle({
      x: MARGIN,
      y: logoY,
      width: logoSize,
      height: logoSize,
      color: COLOR_BG_SUBTLE,
      borderColor: COLOR_BORDER,
      borderWidth: 0.8,
    });
    const initWidth = fontBold.widthOfTextAtSize(initials, 13);
    page1.drawText(initials, {
      x: MARGIN + (logoSize - initWidth) / 2,
      y: logoY + 13,
      font: fontBold,
      size: 13,
      color: COLOR_ACCENT,
    });
  }

  const issuerX = MARGIN + logoSize + 12;
  const issuerLines = wrapText(input.identity.headerTitle, fontBold, 11.5, 220).slice(
    0,
    1,
  );
  page1.drawText(issuerLines[0] ?? "BizFlow", {
    x: issuerX,
    y: headerTopY - 14,
    font: fontBold,
    size: 11.5,
    color: COLOR_DARK,
  });
  const brandSub = [
    "BizFlow",
    input.identity.mode === "company" ? "Company Account" : "Personal Account",
  ].join(" · ");
  page1.drawText(sanitizePdfText(brandSub), {
    x: issuerX,
    y: headerTopY - 28,
    font: fontRegular,
    size: 8.5,
    color: COLOR_MUTED,
  });

  // Right side: PAYMENT RECEIPT + Receipt No
  drawRightAlignedText(
    page1,
    "PAYMENT RECEIPT",
    A4_WIDTH - MARGIN,
    headerTopY - 15,
    fontBold,
    16,
    COLOR_DARK,
  );
  drawRightAlignedText(
    page1,
    `Ref: ${documentNumber}`,
    A4_WIDTH - MARGIN,
    headerTopY - 30,
    fontRegular,
    8.5,
    COLOR_MUTED,
  );

  let cursorY = logoY - 16;
  page1.drawLine({
    start: { x: MARGIN, y: cursorY },
    end: { x: A4_WIDTH - MARGIN, y: cursorY },
    thickness: 0.8,
    color: COLOR_BORDER,
  });

  // -------------------------------------------------------------------------
  // 2. TRANSACTION SUMMARY (Prominent Amount + Status + Type + Date/Time)
  // -------------------------------------------------------------------------
  cursorY -= 16;
  const summaryBoxH = 92;
  const summaryBottomY = cursorY - summaryBoxH;

  page1.drawRectangle({
    x: MARGIN,
    y: summaryBottomY,
    width: CONTENT_WIDTH,
    height: summaryBoxH,
    color: COLOR_BG_SUBTLE,
    borderColor: COLOR_BORDER,
    borderWidth: 0.8,
  });

  const typeLabel = isMoneyIn ? "MONEY IN" : "MONEY OUT";
  const topMetaText = [
    typeLabel,
    statusLabel ? statusLabel.toUpperCase() : null,
    txDateTimeLabel,
  ]
    .filter(Boolean)
    .join("   ·   ");

  page1.drawText(sanitizePdfText(topMetaText), {
    x: MARGIN + 16,
    y: cursorY - 20,
    font: fontBold,
    size: 8.5,
    color: isMoneyIn ? COLOR_GREEN : COLOR_RED,
  });

  page1.drawText(amountFormatted, {
    x: MARGIN + 16,
    y: cursorY - 52,
    font: fontBold,
    size: 26,
    color: COLOR_DARK,
  });

  const wordsLines = wrapText(
    amountWords,
    fontRegular,
    8.5,
    CONTENT_WIDTH - 32,
  ).slice(0, 1);
  if (wordsLines[0]) {
    page1.drawText(wordsLines[0], {
      x: MARGIN + 16,
      y: cursorY - 72,
      font: fontRegular,
      size: 8.5,
      color: COLOR_MUTED,
    });
  }

  // -------------------------------------------------------------------------
  // 3. SENDER & RECIPIENT (Clean Aligned Sections: PAID BY / PAID TO)
  // -------------------------------------------------------------------------
  cursorY = summaryBottomY - 18;
  const colGap = 14;
  const partyW = (CONTENT_WIDTH - colGap) / 2;
  const partyH = 74;
  const partyBottomY = cursorY - partyH;

  const txDisplay = resolveTransactionDisplay(input.transaction);
  const counterpartyName = txDisplay.counterpartyName;

  const ownerDetails = [
    input.identity.mode === "company" ? "Company Account" : "Personal Account",
    noteMeta.ownAccount ? `A/C: ${noteMeta.ownAccount}` : null,
    input.identity.gstin ? `GSTIN: ${input.identity.gstin}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const counterpartyDetails = [
    txDisplay.counterpartyPhone ? `Phone: ${txDisplay.counterpartyPhone}` : null,
    noteMeta.partyUpi ? `UPI: ${noteMeta.partyUpi}` : null,
    noteMeta.appOrBank,
  ]
    .filter(Boolean)
    .join(" · ");

  const leftTitle = isMoneyIn ? "RECEIVED BY" : "PAID BY";
  const rightTitle = isMoneyIn ? "RECEIVED FROM" : "PAID TO";

  const leftName = isMoneyIn
    ? input.identity.headerTitle
    : input.identity.headerTitle;
  const leftMeta = ownerDetails;

  const rightName = isMoneyIn
    ? counterpartyName ?? "Sender not specified"
    : counterpartyName ?? "Beneficiary not specified";
  const rightMeta = counterpartyDetails;

  // Left Party Card
  page1.drawRectangle({
    x: MARGIN,
    y: partyBottomY,
    width: partyW,
    height: partyH,
    color: COLOR_WHITE,
    borderColor: COLOR_BORDER,
    borderWidth: 0.8,
  });
  page1.drawText(leftTitle, {
    x: MARGIN + 12,
    y: cursorY - 17,
    font: fontBold,
    size: 7.5,
    color: COLOR_MUTED,
  });
  const leftLines = wrapText(leftName, fontBold, 11, partyW - 24).slice(0, 2);
  let py = cursorY - 34;
  for (const line of leftLines) {
    page1.drawText(line, {
      x: MARGIN + 12,
      y: py,
      font: fontBold,
      size: 11,
      color: COLOR_DARK,
    });
    py -= 13;
  }
  if (leftMeta) {
    const metaLine = wrapText(leftMeta, fontRegular, 8, partyW - 24).slice(0, 1);
    if (metaLine[0]) {
      page1.drawText(metaLine[0], {
        x: MARGIN + 12,
        y: partyBottomY + 10,
        font: fontRegular,
        size: 8,
        color: COLOR_MUTED,
      });
    }
  }

  // Right Party Card
  const rightX = MARGIN + partyW + colGap;
  page1.drawRectangle({
    x: rightX,
    y: partyBottomY,
    width: partyW,
    height: partyH,
    color: COLOR_WHITE,
    borderColor: COLOR_BORDER,
    borderWidth: 0.8,
  });
  page1.drawText(rightTitle, {
    x: rightX + 12,
    y: cursorY - 17,
    font: fontBold,
    size: 7.5,
    color: COLOR_MUTED,
  });
  const rightLines = wrapText(rightName, fontBold, 11, partyW - 24).slice(0, 2);
  let ty = cursorY - 34;
  for (const line of rightLines) {
    page1.drawText(line, {
      x: rightX + 12,
      y: ty,
      font: fontBold,
      size: 11,
      color: COLOR_DARK,
    });
    ty -= 13;
  }
  if (rightMeta) {
    const metaLine = wrapText(rightMeta, fontRegular, 8, partyW - 24).slice(0, 1);
    if (metaLine[0]) {
      page1.drawText(metaLine[0], {
        x: rightX + 12,
        y: partyBottomY + 10,
        font: fontRegular,
        size: 8,
        color: COLOR_MUTED,
      });
    }
  }

  // -------------------------------------------------------------------------
  // 4. PAYMENT DETAILS TABLE
  // -------------------------------------------------------------------------
  cursorY = partyBottomY - 22;
  page1.drawText("PAYMENT DETAILS", {
    x: MARGIN,
    y: cursorY,
    font: fontBold,
    size: 9,
    color: COLOR_DARK,
  });
  cursorY -= 8;
  page1.drawLine({
    start: { x: MARGIN, y: cursorY },
    end: { x: A4_WIDTH - MARGIN, y: cursorY },
    thickness: 0.8,
    color: COLOR_BORDER,
  });

  const rows: { label: string; value: string }[] = [
    {
      label: "Payment Method",
      value: input.transaction.paymentMethod.replace(/_/g, " ").toUpperCase(),
    },
  ];

  if (input.transaction.referenceNumber?.trim()) {
    rows.push({
      label: "UPI Reference / UTR",
      value: input.transaction.referenceNumber.trim(),
    });
  }

  rows.push({
    label: "Transaction Date & Time",
    value: txDateTimeLabel,
  });

  rows.push({
    label: "Internal Transaction ID",
    value: input.transaction.id,
  });

  rows.push({
    label: "Workspace / Source",
    value: `${input.transaction.workspaceName} (${
      input.transaction.workspaceKind === "personal" ? "Personal" : "Company"
    })`,
  });

  if (input.transaction.projectName?.trim()) {
    rows.push({
      label: "Project",
      value: input.transaction.projectName.trim(),
    });
  }

  if (statusLabel) {
    rows.push({
      label: "Transaction Status",
      value: statusLabel,
    });
  }

  const cleanedNotesForPdf = resolveTransactionDisplay({
    direction: input.transaction.direction,
    personName: input.transaction.personName,
    purpose: input.transaction.purpose,
    category: input.transaction.category,
    notes: noteMeta.remainingNotes,
  }).cleanedNotes;

  rows.push({
    label: "Purpose / Category",
    value: txDisplay.categoryLabel,
  });

  const descParts = [
    txDisplay.purposeLabel !== txDisplay.categoryLabel
      ? txDisplay.purposeLabel
      : null,
    cleanedNotesForPdf,
  ].filter(Boolean);
  if (descParts.length > 0) {
    rows.push({
      label: "Description / Notes",
      value: descParts.join(" — "),
    });
  }

  const labelColW = 160;
  const valueColW = CONTENT_WIDTH - labelColW - 20;

  for (const row of rows) {
    const wrappedVal = wrapText(row.value, fontRegular, 9, valueColW);
    const lineCount = Math.max(1, wrappedVal.length);
    const rowHeight = Math.max(24, lineCount * 12.5 + 11);
    const rowBottomY = cursorY - rowHeight;

    page1.drawText(sanitizePdfText(row.label), {
      x: MARGIN + 4,
      y: cursorY - 16,
      font: fontBold,
      size: 8.5,
      color: COLOR_MUTED,
    });

    let valY = cursorY - 16;
    for (const line of wrappedVal) {
      page1.drawText(line, {
        x: MARGIN + labelColW + 8,
        y: valY,
        font: fontRegular,
        size: 9,
        color: COLOR_DARK,
      });
      valY -= 12.5;
    }

    page1.drawLine({
      start: { x: MARGIN, y: rowBottomY },
      end: { x: A4_WIDTH - MARGIN, y: rowBottomY },
      thickness: 0.5,
      color: COLOR_BORDER,
    });

    cursorY = rowBottomY;
  }

  // -------------------------------------------------------------------------
  // 5. CLEAN FOOTER (Paid by: <actual payer> | No signature block)
  // -------------------------------------------------------------------------
  const footerLineY = 44;
  page1.drawLine({
    start: { x: MARGIN, y: footerLineY },
    end: { x: A4_WIDTH - MARGIN, y: footerLineY },
    thickness: 0.7,
    color: COLOR_BORDER,
  });

  const cleanPreparedBy =
    input.preparedByName?.trim() &&
    input.preparedByName.trim().toLowerCase() !== "authorized user"
      ? input.preparedByName.trim()
      : null;

  const dynamicPayerName = isMoneyIn
    ? counterpartyName || "Counterparty"
    : cleanPreparedBy || input.identity.headerTitle;

  page1.drawText(sanitizePdfText(`Paid by: ${dynamicPayerName}`), {
    x: MARGIN,
    y: 26,
    font: fontBold,
    size: 8.5,
    color: COLOR_DARK,
  });

  drawRightAlignedText(
    page1,
    `Generated from BizFlow  |  ${documentNumber}`,
    A4_WIDTH - MARGIN,
    26,
    fontRegular,
    8,
    COLOR_MUTED,
  );

  // -------------------------------------------------------------------------
  // PAGE 2+: ORIGINAL PAYMENT PROOF (1 Image per Page, Uncropped Aspect Ratio)
  // -------------------------------------------------------------------------
  const proofImages = input.proofImages ?? [];
  for (let idx = 0; idx < proofImages.length; idx += 1) {
    const proof = proofImages[idx];
    const img = await embedImageSafely(pdfDoc, proof.bytes, proof.mimeType);
    const proofPage = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);

    proofPage.drawRectangle({
      x: 0,
      y: 0,
      width: A4_WIDTH,
      height: A4_HEIGHT,
      color: COLOR_WHITE,
    });
    proofPage.drawRectangle({
      x: 0,
      y: A4_HEIGHT - 5,
      width: A4_WIDTH,
      height: 5,
      color: COLOR_ACCENT,
    });

    proofPage.drawText("Original Payment Proof", {
      x: MARGIN,
      y: A4_HEIGHT - 38,
      font: fontBold,
      size: 14,
      color: COLOR_DARK,
    });
    drawRightAlignedText(
      proofPage,
      proofImages.length > 1
        ? `Proof ${idx + 1} of ${proofImages.length}`
        : documentNumber,
      A4_WIDTH - MARGIN,
      A4_HEIGHT - 38,
      fontRegular,
      8.5,
      COLOR_MUTED,
    );

    const proofSubtitle = [
      input.transaction.personName?.trim() || input.identity.headerTitle,
      amountFormatted,
      txDateTimeLabel,
    ]
      .filter(Boolean)
      .join("   ·   ");
    proofPage.drawText(sanitizePdfText(proofSubtitle), {
      x: MARGIN,
      y: A4_HEIGHT - 54,
      font: fontRegular,
      size: 8.5,
      color: COLOR_MUTED,
    });

    const headerDividerY = A4_HEIGHT - 66;
    proofPage.drawLine({
      start: { x: MARGIN, y: headerDividerY },
      end: { x: A4_WIDTH - MARGIN, y: headerDividerY },
      thickness: 0.7,
      color: COLOR_BORDER,
    });

    const areaTopY = headerDividerY - 16;
    const areaBottomY = 44;
    const maxImgW = CONTENT_WIDTH;
    const maxImgH = areaTopY - areaBottomY;
    const scale = Math.min(maxImgW / img.width, maxImgH / img.height);
    const drawW = img.width * scale;
    const drawH = img.height * scale;

    proofPage.drawImage(img, {
      x: MARGIN + (maxImgW - drawW) / 2,
      y: areaBottomY + (maxImgH - drawH) / 2,
      width: drawW,
      height: drawH,
    });

    const caption = sanitizePdfText(proof.title || proof.fileName);
    if (caption) {
      proofPage.drawText(caption, {
        x: MARGIN,
        y: 22,
        font: fontRegular,
        size: 8,
        color: COLOR_MUTED,
      });
    }
    drawRightAlignedText(
      proofPage,
      `Page ${pdfDoc.getPageCount()}`,
      A4_WIDTH - MARGIN,
      22,
      fontRegular,
      8,
      COLOR_MUTED,
    );
  }

  const bytes = await pdfDoc.save();
  return {
    bytes,
    documentNumber,
    pageCount: pdfDoc.getPageCount(),
  };
}

/**
 * Generates an A4 branded Payment Receipt PDF (Money Out) + optional
 * Original Payment Proof pages (Page 2+).
 */
export async function generatePaymentVoucherPdfBytes(
  input: GenerateVoucherPdfInput,
): Promise<{
  bytes: Uint8Array;
  voucherNumber: string;
  pageCount: number;
}> {
  const out = await generateBrandedPaymentPdfBytes(input, "out");
  return {
    bytes: out.bytes,
    voucherNumber: out.documentNumber,
    pageCount: out.pageCount,
  };
}

/**
 * Generates an A4 branded Payment Receipt PDF (Money In) + optional
 * Original Payment Proof pages (Page 2+).
 */
export async function generatePaymentReceiptPdfBytes(
  input: GenerateVoucherPdfInput,
): Promise<{
  bytes: Uint8Array;
  receiptNumber: string;
  pageCount: number;
}> {
  const out = await generateBrandedPaymentPdfBytes(input, "in");
  return {
    bytes: out.bytes,
    receiptNumber: out.documentNumber,
    pageCount: out.pageCount,
  };
}
