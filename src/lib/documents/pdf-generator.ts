import { PDFDocument, PageSizes } from "pdf-lib";

export type PdfPageSizeOption = "a4" | "original";
export type PdfOrientationOption = "portrait" | "landscape";
export type PdfMarginOption = "none" | "compact" | "standard";

export interface PdfGenerationOptions {
  fileName: string;
  pageSize: PdfPageSizeOption;
  orientation: PdfOrientationOption;
  margin: PdfMarginOption;
  fitToPage: boolean;
  imagesPerPage?: 1 | 2;
  imageQuality?: number;
}

export interface PdfInputItem {
  id: string;
  name: string;
  mimeType: string;
  loadBytes: () => Promise<ArrayBuffer>;
}

const MARGIN_POINTS: Record<PdfMarginOption, number> = {
  none: 0,
  compact: 18,
  standard: 36,
};

/**
 * Pure aspect-ratio-preserving fit calculation inside a target bounding box.
 */
export function computeFittedRect(
  contentWidth: number,
  contentHeight: number,
  boxWidth: number,
  boxHeight: number,
  fitToPage = true,
): { width: number; height: number; xOffset: number; yOffset: number } {
  if (
    contentWidth <= 0 ||
    contentHeight <= 0 ||
    boxWidth <= 0 ||
    boxHeight <= 0
  ) {
    return { width: 0, height: 0, xOffset: 0, yOffset: 0 };
  }

  const scale = fitToPage
    ? Math.min(boxWidth / contentWidth, boxHeight / contentHeight)
    : Math.min(1, boxWidth / contentWidth, boxHeight / contentHeight);

  const width = contentWidth * scale;
  const height = contentHeight * scale;
  return {
    width,
    height,
    xOffset: (boxWidth - width) / 2,
    yOffset: (boxHeight - height) / 2,
  };
}

/**
 * Computes top and bottom bounding boxes on a page for 2-up (front/back) image layout.
 */
export function computeTwoUpHalfBoxes(
  pageWidth: number,
  pageHeight: number,
  marginPt: number,
  gapPt = 12,
): {
  top: { x: number; y: number; width: number; height: number };
  bottom: { x: number; y: number; width: number; height: number };
} {
  const availW = Math.max(1, pageWidth - marginPt * 2);
  const availH = Math.max(2, pageHeight - marginPt * 2 - gapPt);
  const halfH = availH / 2;
  return {
    top: {
      x: marginPt,
      y: marginPt + halfH + gapPt,
      width: availW,
      height: halfH,
    },
    bottom: {
      x: marginPt,
      y: marginPt,
      width: availW,
      height: halfH,
    },
  };
}

export function sanitizePdfOutputFileName(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const base = cleaned || "document-bundle";
  return base.toLowerCase().endsWith(".pdf") ? base : `${base}.pdf`;
}

async function rasterizeImageToJpegOrPng(
  bytes: ArrayBuffer,
  mimeType: string,
  quality = 0.9,
): Promise<{ bytes: Uint8Array; format: "jpg" | "png" }> {
  const blob = new Blob([bytes], { type: mimeType || "image/jpeg" });
  const bitmap = await createImageBitmap(blob);
  try {
    const maxDimension = quality < 0.85 ? 1800 : 2400;
    const scale = Math.min(
      1,
      maxDimension / Math.max(bitmap.width, bitmap.height),
    );
    const targetW = Math.max(1, Math.round(bitmap.width * scale));
    const targetH = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Unable to initialize image canvas for PDF conversion.");
    }
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.drawImage(bitmap, 0, 0, targetW, targetH);

    const outBlob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", quality),
    );
    if (!outBlob) {
      throw new Error("Unable to encode image for PDF conversion.");
    }
    const outBuf = await outBlob.arrayBuffer();
    return { bytes: new Uint8Array(outBuf), format: "jpg" };
  } finally {
    bitmap.close();
  }
}

export async function generatePdfFromInputs(
  inputs: PdfInputItem[],
  options: PdfGenerationOptions,
  onProgress?: (label: string) => void,
): Promise<{ file: File; pageCount: number }> {
  if (inputs.length === 0) {
    throw new Error("Select at least one image or PDF to generate a PDF.");
  }

  const pdfDoc = await PDFDocument.create();
  const marginPt = MARGIN_POINTS[options.margin];
  const imagesPerPage = options.imagesPerPage ?? 1;
  const quality = options.imageQuality ?? 0.9;
  const forceReencode = quality < 0.89;

  let activeTwoUpPage: ReturnType<PDFDocument["addPage"]> | null = null;
  let activeTwoUpSlot: "top" | "bottom" = "top";

  for (let i = 0; i < inputs.length; i += 1) {
    const item = inputs[i];
    onProgress?.(`Processing ${item.name} (${i + 1}/${inputs.length})...`);
    const rawBytes = await item.loadBytes();
    const mime = item.mimeType.toLowerCase();

    if (mime === "application/pdf" || item.name.toLowerCase().endsWith(".pdf")) {
      activeTwoUpPage = null;
      activeTwoUpSlot = "top";
      const srcDoc = await PDFDocument.load(rawBytes);
      const copiedPages = await pdfDoc.copyPages(
        srcDoc,
        srcDoc.getPageIndices(),
      );
      for (const p of copiedPages) {
        pdfDoc.addPage(p);
      }
      continue;
    }

    let embeddedImage;
    if (!forceReencode && mime === "image/png" && rawBytes.byteLength <= 4 * 1024 * 1024) {
      try {
        embeddedImage = await pdfDoc.embedPng(rawBytes);
      } catch {
        const converted = await rasterizeImageToJpegOrPng(rawBytes, mime, quality);
        embeddedImage = await pdfDoc.embedJpg(converted.bytes);
      }
    } else if (
      !forceReencode &&
      (mime === "image/jpeg" || mime === "image/jpg") &&
      rawBytes.byteLength <= 4 * 1024 * 1024
    ) {
      try {
        embeddedImage = await pdfDoc.embedJpg(rawBytes);
      } catch {
        const converted = await rasterizeImageToJpegOrPng(rawBytes, mime, quality);
        embeddedImage = await pdfDoc.embedJpg(converted.bytes);
      }
    } else {
      // WEBP, HEIC, large images (> 4 MB), or size-optimized re-encoding
      const converted = await rasterizeImageToJpegOrPng(rawBytes, mime, quality);
      embeddedImage = await pdfDoc.embedJpg(converted.bytes);
    }

    const imgW = embeddedImage.width;
    const imgH = embeddedImage.height;

    if (imagesPerPage === 2) {
      const [a4W, a4H] = PageSizes.A4;
      const pageW = options.orientation === "landscape" ? a4H : a4W;
      const pageH = options.orientation === "landscape" ? a4W : a4H;

      if (!activeTwoUpPage || activeTwoUpSlot === "top") {
        activeTwoUpPage = pdfDoc.addPage([pageW, pageH]);
        activeTwoUpSlot = "top";
      }

      const boxes = computeTwoUpHalfBoxes(pageW, pageH, marginPt, 12);
      const box = activeTwoUpSlot === "top" ? boxes.top : boxes.bottom;
      const rect = computeFittedRect(
        imgW,
        imgH,
        box.width,
        box.height,
        options.fitToPage,
      );

      activeTwoUpPage.drawImage(embeddedImage, {
        x: box.x + rect.xOffset,
        y: box.y + rect.yOffset,
        width: rect.width,
        height: rect.height,
      });

      if (activeTwoUpSlot === "top") {
        activeTwoUpSlot = "bottom";
      } else {
        activeTwoUpPage = null;
        activeTwoUpSlot = "top";
      }
      continue;
    }

    let pageW: number;
    let pageH: number;
    if (options.pageSize === "original") {
      pageW = imgW + marginPt * 2;
      pageH = imgH + marginPt * 2;
    } else {
      const [a4W, a4H] = PageSizes.A4;
      if (options.orientation === "landscape") {
        pageW = a4H;
        pageH = a4W;
      } else {
        pageW = a4W;
        pageH = a4H;
      }
    }

    const page = pdfDoc.addPage([pageW, pageH]);
    const availW = Math.max(1, pageW - marginPt * 2);
    const availH = Math.max(1, pageH - marginPt * 2);
    const rect = computeFittedRect(
      imgW,
      imgH,
      availW,
      availH,
      options.fitToPage,
    );

    page.drawImage(embeddedImage, {
      x: marginPt + rect.xOffset,
      y: marginPt + rect.yOffset,
      width: rect.width,
      height: rect.height,
    });
  }

  onProgress?.("Finalizing PDF document...");
  const pdfBytes = await pdfDoc.save();
  const safeName = sanitizePdfOutputFileName(options.fileName);
  const blob = new Blob([Uint8Array.from(pdfBytes)], {
    type: "application/pdf",
  });
  const file = new File([blob], safeName, { type: "application/pdf" });

  return {
    file,
    pageCount: pdfDoc.getPageCount(),
  };
}

