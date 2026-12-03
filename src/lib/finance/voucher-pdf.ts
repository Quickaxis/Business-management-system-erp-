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

// Corporate Navy / Royal Blue / Teal palette inspired by the reference design
const COLOR_NAVY = rgb(0.09, 0.2, 0.42); // #17336B
const COLOR_BLUE = rgb(0.15, 0.45, 0.76); // #2673C2
const COLOR_TEAL = rgb(0.37, 0.76, 0.9); // #5EC2E6
const COLOR_ICE = rgb(0.93, 0.96, 1); // #EDF5FF
const COLOR_DARK = rgb(0.07, 0.11, 0.2); // #121C33
const COLOR_MUTED = rgb(0.39, 0.45, 0.55); // #64748B
const COLOR_BORDER = rgb(0.84, 0.88, 0.94); // #D6E0F0
const COLOR_BG_SUBTLE = rgb(0.97, 0.98, 1); // #F7FAFF
const COLOR_WHITE = rgb(1, 1, 1);

function getInitials(name: string): string {
  const words = sanitizePdfText(name)
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return "BO";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0] ?? ""}${words[1][0] ?? ""}`.toUpperCase();
}

function formatTransactionStatusForPdf(
  status: string | null | undefined,
): string | null {
  const normalized = status?.trim().toLowerCase();
  if (!normalized) return null;
  if (normalized === "settled") return "Completed";
  if (normalized === "proof_attached") return "Recorded";
  if (normalized === "pending") return "Pending";
  return normalized
    .replace(/_/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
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

function drawTopRightGeometricAccents(page: PDFPage) {
  // Subtle Bauhaus / corporate geometric motif on the top-right corner of the navy header
  const rightEdge = A4_WIDTH;
  const topEdge = A4_HEIGHT;

  // Blue block
  page.drawRectangle({
    x: rightEdge - 92,
    y: topEdge - 108,
    width: 92,
    height: 108,
    color: COLOR_BLUE,
  });

  // Teal vertical accent strip
  page.drawRectangle({
    x: rightEdge - 46,
    y: topEdge - 54,
    width: 46,
    height: 54,
    color: COLOR_TEAL,
  });

  // Navy circle cutout overlay for geometric balance
  page.drawCircle({
    x: rightEdge - 46,
    y: topEdge - 54,
    size: 24,
    color: COLOR_NAVY,
  });

  // Small teal accent dot
  page.drawCircle({
    x: rightEdge - 20,
    y: topEdge - 84,
    size: 8,
    color: COLOR_TEAL,
  });

  // Horizontal navy bars inside the blue block
  page.drawRectangle({
    x: rightEdge - 84,
    y: topEdge - 96,
    width: 34,
    height: 6,
    color: COLOR_NAVY,
  });
  page.drawRectangle({
    x: rightEdge - 84,
    y: topEdge - 84,
    width: 34,
    height: 6,
    color: COLOR_TEAL,
  });
}

function drawBottomGeometricFooter(page: PDFPage, footerHeight: number) {
  page.drawRectangle({
    x: 0,
    y: 0,
    width: A4_WIDTH,
    height: footerHeight,
    color: COLOR_NAVY,
  });

  // Left geometric accent block
  page.drawRectangle({
    x: 0,
    y: 0,
    width: 82,
    height: footerHeight,
    color: COLOR_BLUE,
  });
  page.drawRectangle({
    x: 0,
    y: footerHeight - 28,
    width: 42,
    height: 28,
    color: COLOR_TEAL,
  });
  page.drawCircle({
    x: 56,
    y: 24,
    size: 14,
    color: COLOR_NAVY,
  });

  // Right geometric accent block
  page.drawRectangle({
    x: A4_WIDTH - 86,
    y: 0,
    width: 86,
    height: footerHeight,
    color: COLOR_BLUE,
  });
  page.drawCircle({
    x: A4_WIDTH - 36,
    y: 34,
    size: 16,
    color: COLOR_TEAL,
  });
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
        : "Payment Voucher PDF generation is only supported for Money Out transactions.",
    );
  }

  const pdfDoc = await PDFDocument.create();
  const fontRegular = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const fontBold = await pdfDoc.embedFont(StandardFonts.HelveticaBold);

  const documentNumber = isMoneyIn
    ? formatReceiptNumber(input.transaction.id, input.transaction.transactionDate)
    : formatVoucherNumber(input.transaction.id, input.transaction.transactionDate);
  const documentTitle = isMoneyIn ? "PAYMENT RECEIPT" : "PAYMENT VOUCHER";
  const docNoLabel = isMoneyIn ? "Receipt No:" : "Voucher No:";
  const parsedDateTime = parsePaymentDateTime(
    input.transaction.transactionDate,
    input.transaction.notes,
  );
  const txDateLabel = parsedDateTime.dateLabel;
  const txDateTimeLabel = parsedDateTime.dateTimeLabel;
  const amountFormatted = formatInrForPdf(input.transaction.amount);
  const amountWords = amountToIndianWords(input.transaction.amount);

  const page1 = pdfDoc.addPage([A4_WIDTH, A4_HEIGHT]);

  // White background
  page1.drawRectangle({
    x: 0,
    y: 0,
    width: A4_WIDTH,
    height: A4_HEIGHT,
    color: COLOR_WHITE,
  });

  // -------------------------------------------------------------------------
  // 1. TOP HEADER (Left Logo/Identity + Right Deep Navy Geometric Banner)
  // -------------------------------------------------------------------------
  const bannerHeight = 108;
  const bannerBottomY = A4_HEIGHT - bannerHeight;
  const bannerStartX = 224;

  // Deep navy right header block
  page1.drawRectangle({
    x: bannerStartX,
    y: bannerBottomY,
    width: A4_WIDTH - bannerStartX,
    height: bannerHeight,
    color: COLOR_NAVY,
  });
  drawTopRightGeometricAccents(page1);

  // Document heading inside navy header
  page1.drawText(documentTitle, {
    x: bannerStartX + 22,
    y: A4_HEIGHT - 54,
    font: fontBold,
    size: 20,
    color: COLOR_WHITE,
  });
  page1.drawText(
    isMoneyIn
      ? "OFFICIAL ACKNOWLEDGEMENT OF RECEIPT"
      : "OFFICIAL PAYMENT DISBURSEMENT VOUCHER",
    {
      x: bannerStartX + 22,
      y: A4_HEIGHT - 74,
      font: fontRegular,
      size: 7.5,
      color: COLOR_TEAL,
    },
  );

  // Left top-corner branding: Uploaded Company Logo OR clean monogram
  let logoDrawn = false;
  const logoBoxX = MARGIN;
  const logoBoxY = A4_HEIGHT - 82;
  const logoSize = 48;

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
          x: logoBoxX,
          y: logoBoxY,
          width: logoSize,
          height: logoSize,
          color: COLOR_WHITE,
          borderColor: COLOR_BORDER,
          borderWidth: 0.7,
        });
        page1.drawImage(logoImg, {
          x: logoBoxX + (logoSize - drawW) / 2,
          y: logoBoxY + (logoSize - drawH) / 2,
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
      x: logoBoxX,
      y: logoBoxY,
      width: logoSize,
      height: logoSize,
      color: COLOR_NAVY,
    });
    page1.drawRectangle({
      x: logoBoxX + logoSize - 10,
      y: logoBoxY + logoSize - 10,
      width: 10,
      height: 10,
      color: COLOR_TEAL,
    });
    const initWidth = fontBold.widthOfTextAtSize(initials, 16);
    page1.drawText(initials, {
      x: logoBoxX + (logoSize - initWidth) / 2,
      y: logoBoxY + 18,
      font: fontBold,
      size: 16,
      color: COLOR_WHITE,
    });
  }

  // Issuer name next to logo/monogram in top-left white zone
  const issuerX = logoBoxX + logoSize + 10;
  const issuerMaxW = bannerStartX - issuerX - 10;
  const issuerLines = wrapText(
    input.identity.headerTitle,
    fontBold,
    11,
    issuerMaxW,
  ).slice(0, 2);
  let issuerY = A4_HEIGHT - 46;
  for (const line of issuerLines) {
    page1.drawText(line, {
      x: issuerX,
      y: issuerY,
      font: fontBold,
      size: 11,
      color: COLOR_DARK,
    });
    issuerY -= 14;
  }
  if (input.identity.subtitle) {
    const subLines = wrapText(
      input.identity.subtitle,
      fontRegular,
      8,
      issuerMaxW,
    ).slice(0, 1);
    for (const line of subLines) {
      page1.drawText(line, {
        x: issuerX,
        y: issuerY,
        font: fontRegular,
        size: 8,
        color: COLOR_MUTED,
      });
    }
  }

  // -------------------------------------------------------------------------
  // 2. METADATA STRIP (Doc No, Date, Status)
  // -------------------------------------------------------------------------
  let cursorY = bannerBottomY - 22;
  page1.drawText(
    input.identity.mode === "company"
      ? "COMPANY ACCOUNT DOCUMENT"
      : "PERSONAL ACCOUNT DOCUMENT",
    {
      x: MARGIN,
      y: cursorY,
      font: fontBold,
      size: 8,
      color: COLOR_BLUE,
    },
  );

  drawRightAlignedText(
    page1,
    `${docNoLabel} ${documentNumber}`,
    A4_WIDTH - MARGIN,
    cursorY,
    fontBold,
    9.5,
    COLOR_DARK,
  );
  const statusLabel = formatTransactionStatusForPdf(input.transaction.status);
  drawRightAlignedText(
    page1,
    statusLabel ? `Date: ${txDateLabel}   |   Status: ${statusLabel}` : `Date: ${txDateLabel}`,
    A4_WIDTH - MARGIN,
    cursorY - 14,
    fontRegular,
    8.5,
    COLOR_MUTED,
  );

  cursorY -= 26;
  page1.drawLine({
    start: { x: MARGIN, y: cursorY },
    end: { x: A4_WIDTH - MARGIN, y: cursorY },
    thickness: 1.2,
    color: COLOR_BLUE,
  });

  // -------------------------------------------------------------------------
  // 3. PROMINENT TWO-COLUMN PARTIES SECTION (PAID BY / PAID TO or RECEIVED BY / FROM)
  // -------------------------------------------------------------------------
  cursorY -= 14;
  const colGap = 14;
  const partyCardW = (CONTENT_WIDTH - colGap) / 2;
  const partyCardH = 82;
  const partyBottomY = cursorY - partyCardH;

  const leftPartyLabel = isMoneyIn ? "RECEIVED BY" : "PAID BY";
  const rightPartyLabel = isMoneyIn ? "RECEIVED FROM" : "PAID TO";
  const counterpartyFallback = isMoneyIn
    ? "Payer Not Specified"
    : "Beneficiary Not Specified";
  const counterpartyName =
    input.transaction.personName?.trim() || counterpartyFallback;

  // Left Party Card (Workspace Owner / Company)
  page1.drawRectangle({
    x: MARGIN,
    y: partyBottomY,
    width: partyCardW,
    height: partyCardH,
    color: COLOR_BG_SUBTLE,
    borderColor: COLOR_BORDER,
    borderWidth: 0.8,
  });
  page1.drawRectangle({
    x: MARGIN,
    y: cursorY - 3,
    width: partyCardW,
    height: 3,
    color: COLOR_NAVY,
  });
  page1.drawText(leftPartyLabel, {
    x: MARGIN + 12,
    y: cursorY - 18,
    font: fontBold,
    size: 7.5,
    color: COLOR_BLUE,
  });
  const leftNameLines = wrapText(
    input.identity.headerTitle,
    fontBold,
    12,
    partyCardW - 24,
  ).slice(0, 2);
  let ly = cursorY - 36;
  for (const line of leftNameLines) {
    page1.drawText(line, {
      x: MARGIN + 12,
      y: ly,
      font: fontBold,
      size: 12,
      color: COLOR_DARK,
    });
    ly -= 15;
  }
  const leftMeta = [
    input.identity.mode === "company" && input.identity.gstin
      ? `GSTIN: ${input.identity.gstin}`
      : null,
    input.transaction.workspaceName,
  ]
    .filter(Boolean)
    .join(" · ");
  if (leftMeta) {
    const metaLines = wrapText(leftMeta, fontRegular, 8, partyCardW - 24).slice(0, 1);
    for (const line of metaLines) {
      page1.drawText(line, {
        x: MARGIN + 12,
        y: partyBottomY + 10,
        font: fontRegular,
        size: 8,
        color: COLOR_MUTED,
      });
    }
  }

  // Right Party Card (Counterparty: Payer or Beneficiary)
  const rightCardX = MARGIN + partyCardW + colGap;
  page1.drawRectangle({
    x: rightCardX,
    y: partyBottomY,
    width: partyCardW,
    height: partyCardH,
    color: COLOR_BG_SUBTLE,
    borderColor: COLOR_BORDER,
    borderWidth: 0.8,
  });
  page1.drawRectangle({
    x: rightCardX,
    y: cursorY - 3,
    width: partyCardW,
    height: 3,
    color: COLOR_TEAL,
  });
  page1.drawText(rightPartyLabel, {
    x: rightCardX + 12,
    y: cursorY - 18,
    font: fontBold,
    size: 7.5,
    color: COLOR_BLUE,
  });
  const rightNameLines = wrapText(
    counterpartyName,
    fontBold,
    12,
    partyCardW - 24,
  ).slice(0, 2);
  let ry = cursorY - 36;
  for (const line of rightNameLines) {
    page1.drawText(line, {
      x: rightCardX + 12,
      y: ry,
      font: fontBold,
      size: 12,
      color: COLOR_DARK,
    });
    ry -= 15;
  }
  page1.drawText(
    sanitizePdfText(
      isMoneyIn ? "Counterparty / Payer" : "Counterparty / Beneficiary",
    ),
    {
      x: rightCardX + 12,
      y: partyBottomY + 10,
      font: fontRegular,
      size: 8,
      color: COLOR_MUTED,
    },
  );

  // -------------------------------------------------------------------------
  // 4. AMOUNT SECTION (Amount Paid / Received + Indian Words)
  // -------------------------------------------------------------------------
  cursorY = partyBottomY - 14;
  const wordsLines = wrapText(
    `Amount in Words: ${amountWords}`,
    fontBold,
    8.5,
    CONTENT_WIDTH - 220,
  ).slice(0, 2);
  const amountBoxH = Math.max(66, 40 + wordsLines.length * 12);
  const amountBoxBottomY = cursorY - amountBoxH;

  page1.drawRectangle({
    x: MARGIN,
    y: amountBoxBottomY,
    width: CONTENT_WIDTH,
    height: amountBoxH,
    color: COLOR_ICE,
    borderColor: COLOR_BLUE,
    borderWidth: 0.9,
  });
  page1.drawRectangle({
    x: MARGIN,
    y: amountBoxBottomY,
    width: 5,
    height: amountBoxH,
    color: COLOR_NAVY,
  });

  page1.drawText(isMoneyIn ? "AMOUNT RECEIVED" : "AMOUNT PAID", {
    x: MARGIN + 16,
    y: cursorY - 18,
    font: fontBold,
    size: 8,
    color: COLOR_BLUE,
  });

  let wordsY = cursorY - 36;
  for (const line of wordsLines) {
    page1.drawText(line, {
      x: MARGIN + 16,
      y: wordsY,
      font: fontBold,
      size: 8.5,
      color: COLOR_DARK,
    });
    wordsY -= 12;
  }

  drawRightAlignedText(
    page1,
    amountFormatted,
    A4_WIDTH - MARGIN - 16,
    cursorY - 40,
    fontBold,
    20,
    COLOR_NAVY,
  );

  // -------------------------------------------------------------------------
  // 5. PAYMENT PARTICULARS (Omit empty fields, no hardcoded "Vendor Payment")
  // -------------------------------------------------------------------------
  cursorY = amountBoxBottomY - 22;
  page1.drawText("PAYMENT PARTICULARS", {
    x: MARGIN,
    y: cursorY,
    font: fontBold,
    size: 9.5,
    color: COLOR_NAVY,
  });
  cursorY -= 6;
  page1.drawLine({
    start: { x: MARGIN, y: cursorY },
    end: { x: A4_WIDTH - MARGIN, y: cursorY },
    thickness: 1.1,
    color: COLOR_BLUE,
  });
  cursorY -= 4;

  const rows: { label: string; value: string }[] = [
    {
      label: "Payment Method",
      value: input.transaction.paymentMethod.replace(/_/g, " ").toUpperCase(),
    },
  ];

  if (input.transaction.referenceNumber?.trim()) {
    rows.push({
      label: "UTR / Reference ID",
      value: input.transaction.referenceNumber.trim(),
    });
  }

  rows.push({
    label: "Transaction Date",
    value: txDateTimeLabel,
  });

  if (input.transaction.purpose?.trim()) {
    rows.push({
      label: "Purpose / Description",
      value: input.transaction.purpose.trim(),
    });
  }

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

  rows.push({
    label: "Workspace",
    value: `${input.transaction.workspaceName} (${
      input.transaction.workspaceKind === "personal" ? "Personal" : "Company"
    })`,
  });

  if (input.transaction.notes?.trim()) {
    rows.push({
      label: "Notes",
      value: input.transaction.notes.trim(),
    });
  }

  const labelColW = 156;
  const valueColW = CONTENT_WIDTH - labelColW - 24;

  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    const wrappedVal = wrapText(row.value, fontRegular, 9, valueColW);
    const lineCount = Math.max(1, wrappedVal.length);
    const rowHeight = Math.max(24, lineCount * 12.5 + 11);
    const rowBottomY = cursorY - rowHeight;

    page1.drawRectangle({
      x: MARGIN,
      y: rowBottomY,
      width: CONTENT_WIDTH,
      height: rowHeight,
      color: i % 2 === 0 ? COLOR_WHITE : COLOR_BG_SUBTLE,
      borderColor: COLOR_BORDER,
      borderWidth: 0.6,
    });

    page1.drawText(sanitizePdfText(row.label), {
      x: MARGIN + 12,
      y: cursorY - 15,
      font: fontBold,
      size: 8.5,
      color: COLOR_MUTED,
    });

    let valY = cursorY - 15;
    for (const line of wrappedVal) {
      page1.drawText(line, {
        x: MARGIN + labelColW + 10,
        y: valY,
        font: fontRegular,
        size: 9,
        color: COLOR_DARK,
      });
      valY -= 12.5;
    }

    cursorY = rowBottomY;
  }

  // -------------------------------------------------------------------------
  // 6. OPTIONAL AUTHORIZED SIGNATORY + GEOMETRIC FOOTER
  // -------------------------------------------------------------------------
  const footerHeight = 68;
  const sigBaseY = Math.max(footerHeight + 24, Math.min(cursorY - 36, 134));

  const cleanPreparedBy =
    input.preparedByName?.trim() &&
    input.preparedByName.trim().toLowerCase() !== "authorized user"
      ? input.preparedByName.trim()
      : null;

  if (cleanPreparedBy) {
    page1.drawText(sanitizePdfText(`Recorded by: ${cleanPreparedBy}`), {
      x: MARGIN,
      y: sigBaseY + 6,
      font: fontRegular,
      size: 8,
      color: COLOR_MUTED,
    });
  }

  const customSignatory =
    input.identity.mode === "company" && input.identity.signatoryName?.trim()
      ? input.identity.signatoryName.trim()
      : null;

  page1.drawLine({
    start: { x: A4_WIDTH - MARGIN - 170, y: sigBaseY + 14 },
    end: { x: A4_WIDTH - MARGIN, y: sigBaseY + 14 },
    thickness: 0.8,
    color: COLOR_MUTED,
  });
  drawRightAlignedText(
    page1,
    customSignatory ? `${customSignatory} · Authorized Signatory` : "Authorized Signatory",
    A4_WIDTH - MARGIN,
    sigBaseY + 2,
    fontBold,
    8.5,
    COLOR_DARK,
  );

  // Bottom Deep Navy Geometric Footer
  drawBottomGeometricFooter(page1, footerHeight);

  const footerCenterX = 104;
  page1.drawText(sanitizePdfText(input.identity.headerTitle), {
    x: footerCenterX,
    y: 42,
    font: fontBold,
    size: 10,
    color: COLOR_WHITE,
  });

  const optionalContactLine = [
    input.identity.phone,
    input.identity.email,
    input.identity.website,
    input.identity.address,
  ]
    .filter((v): v is string => Boolean(v && v.trim()))
    .join("   |   ");

  if (optionalContactLine) {
    const contactLines = wrapText(
      optionalContactLine,
      fontRegular,
      8,
      A4_WIDTH - footerCenterX - 104,
    ).slice(0, 2);
    let cy = 27;
    for (const line of contactLines) {
      page1.drawText(line, {
        x: footerCenterX,
        y: cy,
        font: fontRegular,
        size: 8,
        color: COLOR_TEAL,
      });
      cy -= 10;
    }
  } else {
    page1.drawText(
      `Generated from Business OS  |  ${documentNumber}`,
      {
        x: footerCenterX,
        y: 26,
        font: fontRegular,
        size: 8,
        color: COLOR_TEAL,
      },
    );
  }

  // -------------------------------------------------------------------------
  // PAGE 2+: Payment Proof / Supporting Images (Preserving Aspect Ratio)
  // -------------------------------------------------------------------------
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
        y: A4_HEIGHT - 10,
        width: A4_WIDTH,
        height: 10,
        color: COLOR_NAVY,
      });

      const pHeaderBottom = A4_HEIGHT - 84;
      proofPage.drawRectangle({
        x: MARGIN,
        y: pHeaderBottom,
        width: CONTENT_WIDTH,
        height: 54,
        color: COLOR_BG_SUBTLE,
        borderColor: COLOR_BORDER,
        borderWidth: 0.8,
      });

      proofPage.drawText("Payment Proof / Supporting Document", {
        x: MARGIN + 14,
        y: A4_HEIGHT - 50,
        font: fontBold,
        size: 12.5,
        color: COLOR_NAVY,
      });
      proofPage.drawText(
        sanitizePdfText(
          `${input.identity.headerTitle}  |  ${isMoneyIn ? "From" : "To"} ${counterpartyName}  |  ${amountFormatted}`,
        ),
        {
          x: MARGIN + 14,
          y: A4_HEIGHT - 68,
          font: fontRegular,
          size: 8.5,
          color: COLOR_MUTED,
        },
      );
      drawRightAlignedText(
        proofPage,
        `${docNoLabel} ${documentNumber}`,
        A4_WIDTH - MARGIN - 14,
        A4_HEIGHT - 50,
        fontBold,
        9.5,
        COLOR_DARK,
      );
      drawRightAlignedText(
        proofPage,
        `Date: ${txDateLabel}`,
        A4_WIDTH - MARGIN - 14,
        A4_HEIGHT - 67,
        fontRegular,
        8.5,
        COLOR_MUTED,
      );

      const areaTopY = pHeaderBottom - 16;
      const areaBottomY = 48;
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
        const gap = 14;
        const slotH = (areaHeight - gap) / 2;
        batch.forEach((item, idx) => {
          const slotBottomY = idx === 0 ? areaBottomY + slotH + gap : areaBottomY;
          const captionH = 20;
          const maxImgW = CONTENT_WIDTH - 24;
          const maxImgH = slotH - captionH - 18;
          const scale = Math.min(
            maxImgW / item.img.width,
            maxImgH / item.img.height,
          );
          const drawW = item.img.width * scale;
          const drawH = item.img.height * scale;

          proofPage.drawRectangle({
            x: MARGIN,
            y: slotBottomY,
            width: CONTENT_WIDTH,
            height: slotH,
            color: COLOR_WHITE,
            borderColor: COLOR_BORDER,
            borderWidth: 0.8,
          });
          proofPage.drawImage(item.img, {
            x: MARGIN + (CONTENT_WIDTH - drawW) / 2,
            y: slotBottomY + captionH + 9 + (maxImgH - drawH) / 2,
            width: drawW,
            height: drawH,
          });
          proofPage.drawText(
            sanitizePdfText(
              `Attachment ${start + idx + 1}: ${item.title || item.fileName}`,
            ),
            {
              x: MARGIN + 12,
              y: slotBottomY + 8,
              font: fontBold,
              size: 8,
              color: COLOR_MUTED,
            },
          );
        });
      }

      drawRightAlignedText(
        proofPage,
        `Page ${pdfDoc.getPageCount()}`,
        A4_WIDTH - MARGIN,
        24,
        fontRegular,
        8,
        COLOR_MUTED,
      );
    }
  }

  const bytes = await pdfDoc.save();
  return {
    bytes,
    documentNumber,
    pageCount: pdfDoc.getPageCount(),
  };
}

/**
 * Generates an A4 branded Payment Voucher PDF (Money Out) + optional
 * Payment Proof / Supporting Document pages (Page 2+).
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
 * Payment Proof / Supporting Document pages (Page 2+).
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
