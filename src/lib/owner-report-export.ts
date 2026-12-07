import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  AlignmentType, BorderStyle, Document, Footer, HeadingLevel, ImageRun, Packer, PageNumber,
  Paragraph, Table, TableCell, TableLayoutType, TableRow, TextRun, WidthType,
} from "docx";
import PDFDocument from "pdfkit";
import sharp from "sharp";
import { ownerReportContent, type ReportChart, type ReportTable } from "@/lib/owner-report-content";
import type { OwnerReportDetails } from "@/lib/owner-report";

const ink = "163341";
const subdued = "4C6068";
const rule = "D9E4E6";
const pale = "F3F8F7";
const gold = "956225";
const highlight = "DCEFEB";
const margin = 72;
const width = 468;
const font = "Arial";
const footerLabel = "RentHome Departamentos";
const h = (color: string) => `#${color}`;
type Report = ReturnType<typeof ownerReportContent>;

const borders = {
  top: { style: BorderStyle.NONE }, bottom: { style: BorderStyle.NONE },
  left: { style: BorderStyle.NONE }, right: { style: BorderStyle.NONE },
  insideHorizontal: { style: BorderStyle.SINGLE, color: rule, size: 4 },
  insideVertical: { style: BorderStyle.NONE },
};

function wordTable(data: ReportTable) {
  const widths = data.widths.map((fraction) => Math.round(width * 20 * fraction));
  return new Table({
    width: { size: width * 20, type: WidthType.DXA }, columnWidths: widths, layout: TableLayoutType.FIXED, borders,
    margins: { top: 85, bottom: 85, left: 120, right: 120 },
    rows: [data.headers, ...data.rows].map((cells, row) => {
      const header = row === 0;
      const emphasized = data.emphasizeLast && row === data.rows.length;
      return new TableRow({ tableHeader: header, cantSplit: true, children: cells.map((value, column) => new TableCell({
        width: { size: widths[column], type: WidthType.DXA },
        shading: { fill: header ? ink : emphasized ? highlight : row % 2 ? pale : "FFFFFF" },
        children: [new Paragraph({
          alignment: data.numeric?.includes(column) ? AlignmentType.RIGHT : AlignmentType.LEFT,
          keepNext: header, spacing: { after: 0, line: 235 },
          children: [new TextRun({ text: value, color: header ? "FFFFFF" : ink, bold: header || emphasized, size: 21, font })],
        })],
      })) });
    }),
  });
}

const noBorders = { ...borders, insideHorizontal: { style: BorderStyle.NONE } };

function wordLayout(columnWidths: [number, number], left: Paragraph[], right: Paragraph[]) {
  return new Table({
    width: { size: width * 20, type: WidthType.DXA }, columnWidths, layout: TableLayoutType.FIXED,
    borders: noBorders, margins: { top: 0, bottom: 0, left: 0, right: 0 },
    rows: [new TableRow({ cantSplit: true, children: [left, right].map((children, index) => new TableCell({
      children, width: { size: columnWidths[index], type: WidthType.DXA },
    })) })],
  });
}

const wordText = (text: string, size: number, color: string, bold = false) => new TextRun({ text, size, color, bold, font });

function wordChart(chart: ReportChart, image: Buffer) {
  const stats = [
    new Paragraph({ spacing: { before: 50, after: 15 }, children: [
      wordText(chart.occupancy, 47, ink, true), wordText("   Ocupación", 20, subdued, true),
    ] }),
    new Paragraph({ spacing: { after: 120 }, children: [
      wordText(chart.rate, 22, ink, true), wordText("   Tarifa promedio por noche", 19, subdued),
    ] }),
    ...chart.parts.map(({ label, value, color }) => new Paragraph({ spacing: { after: 48 }, children: [
      wordText("■  ", 19, color), wordText(`${label}   `, 19, subdued), wordText(String(value), 20, ink, true),
    ] })),
  ];
  return wordLayout([2760, width * 20 - 2760], [new Paragraph({
    spacing: { after: 0 }, children: [new ImageRun({
      type: "png", data: image, transformation: { width: 152, height: 152 },
      altText: { title: "Distribución de las noches", description: "Noches ocupadas, libres y bloqueadas", name: "Gráfica de ocupación" },
    })],
  })], stats);
}

async function donutChart(chart: ReportChart) {
  const total = chart.parts.reduce((sum, part) => sum + part.value, 0);
  const circumference = 2 * Math.PI * 82;
  const showGaps = chart.parts.filter(({ value }) => value > 0).length > 1;
  let position = 0;
  const rings = chart.parts.filter(({ value }) => value > 0).map(({ value, color }) => {
    const length = circumference * value / total;
    const dash = showGaps ? ` stroke-dasharray="${length - Math.min(4, length / 3)} ${circumference}" stroke-dashoffset="${-position}"` : "";
    position += length;
    return `<circle cx="106" cy="106" r="82" stroke="#${color}"${dash}/>`;
  });
  const graphic = `<svg xmlns="http://www.w3.org/2000/svg" width="424" height="424" viewBox="0 0 212 212"><g fill="none" stroke-width="30" transform="rotate(-90 106 106)"><circle cx="106" cy="106" r="82" stroke="#E6EEF0"/>${rings.join("")}</g></svg>`;
  return sharp(Buffer.from(graphic)).png().toBuffer();
}

async function renderWord(report: Report, logo: Buffer, chart: Buffer) {
  const children: (Paragraph | Table)[] = [
    wordLayout([7600, width * 20 - 7600], [
      new Paragraph({ heading: HeadingLevel.TITLE, spacing: { before: 120, after: 105 }, children: [wordText(report.title, 48, ink, true)] }),
      new Paragraph({ spacing: { after: 90 }, children: [wordText(report.period, 24, gold, true)] }),
    ], [new Paragraph({ alignment: AlignmentType.RIGHT, spacing: { after: 0 }, children: [
      new ImageRun({ type: "jpg", data: logo, transformation: { width: 76, height: 76 }, altText: { title: "RentHome Departamentos", description: "Logotipo de RentHome Departamentos", name: "RentHome Departamentos" } }),
    ] })]),
    new Paragraph({ keepNext: true, spacing: { after: 80, line: 90 }, border: { bottom: { style: BorderStyle.SINGLE, color: "D0AB73", size: 9, space: 1 } } }),
  ];
  let pageBreakBefore = false;
  for (const block of report.blocks) {
    if (block.kind === "table") { children.push(wordTable(block.table)); continue; }
    if (block.kind === "chart") { children.push(wordChart(block, chart)); continue; }
    if (block.kind === "page") { pageBreakBefore = true; continue; }
    const header = block.kind !== "note";
    const style = header ? HeadingLevel.HEADING_1 : undefined;
    children.push(new Paragraph({
      heading: style, pageBreakBefore, keepNext: header, keepLines: true,
      spacing: { before: header && !pageBreakBefore ? 180 : 0, after: 90 },
      children: [wordText(block.text, header ? 28 : 19, header ? ink : subdued, header)],
    }));
    pageBreakBefore = false;
  }
  const document = new Document({
    title: "Informe de administración", creator: "RentHome Departamentos",
    styles: { default: { document: { run: { font, size: 22, color: ink }, paragraph: { spacing: { after: 100 } } } } },
    sections: [{
      properties: { page: { size: { width: 12240, height: 15840 }, margin: { top: 1080, bottom: 1080, left: 1440, right: 1440 } } },
      children,
      footers: { default: new Footer({ children: [new Paragraph({
        alignment: AlignmentType.CENTER,
        children: [new TextRun({ text: `${footerLabel}   —   Página `, size: 18, font, color: subdued }), new TextRun({ children: [PageNumber.CURRENT], size: 18, font, color: subdued })],
      })] }) },
    }],
  });
  return Packer.toBuffer(document);
}

async function renderPdf(report: Report, logo: Buffer, chart: Buffer) {
  const arialDir = process.env.OWNER_REPORT_ARIAL_DIR || (process.platform === "win32" ? path.join(process.env.WINDIR || "C:/Windows", "Fonts") : "");
  const arial = arialDir ? await Promise.all([
    readFile(path.join(arialDir, "arial.ttf")),
    readFile(path.join(arialDir, "arialbd.ttf")),
  ]) : null;
  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({ size: "LETTER", bufferPages: true, margins: { top: 54, bottom: 54, left: margin, right: margin }, info: { Title: "Informe de administración", Author: "RentHome Departamentos" } });
    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("error", reject);
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    const regularFont = arial ? "Arial" : "Helvetica";
    const boldFont = arial ? "Arial Bold" : "Helvetica-Bold";
    if (arial) doc.registerFont(regularFont, arial[0]).registerFont(boldFont, arial[1]);
    const room = (height: number) => { if (doc.y + height > doc.page.maxY()) doc.addPage(); };
    const drawTable = (data: ReportTable) => {
      const sizes = data.widths.map((fraction) => width * fraction);
      const rowHeight = (values: string[], bold: boolean) => {
        doc.font(bold ? boldFont : regularFont).fontSize(9.5);
        return Math.max(...values.map((value, index) => doc.heightOfString(value, { width: sizes[index] - 11 }))) + 10;
      };
      const drawRow = (values: string[], header: boolean, row: number) => {
        const last = data.emphasizeLast && row === data.rows.length;
        const height = rowHeight(values, header || Boolean(last));
        const y = doc.y;
        doc.rect(margin, y, width, height).fill(h(header ? ink : last ? highlight : row % 2 ? pale : "FFFFFF"));
        doc.fillColor(h(header ? "FFFFFF" : ink));
        let x = margin;
        values.forEach((value, column) => {
          doc.text(value, x + 5.5, y + 5, { width: sizes[column] - 11, align: data.numeric?.includes(column) ? "right" : "left" });
          x += sizes[column];
        });
        doc.moveTo(margin, y + height).lineTo(margin + width, y + height).lineWidth(0.45).strokeColor(h(rule)).stroke();
        doc.x = margin;
        doc.y = y + height;
      };
      const headerHeight = rowHeight(data.headers, true);
      room(headerHeight + (data.rows.length ? rowHeight(data.rows[0], false) : 0));
      drawRow(data.headers, true, 0);
      data.rows.forEach((values, index) => {
        if (doc.y + rowHeight(values, false) > doc.page.maxY()) {
          doc.addPage();
          drawRow(data.headers, true, 0);
        }
        drawRow(values, false, index + 1);
      });
      doc.y += 6;
    };
    const top = doc.y;
    doc.image(logo, margin + width - 57, top, { fit: [57, 57] });
    doc.font(boldFont).fontSize(24).fillColor(h(ink)).text(report.title, margin, top + 7, { width: 385 });
    doc.font(boldFont).fontSize(12).fillColor(h(gold)).text(report.period, margin, doc.y + 4, { width: 385 });
    doc.moveTo(margin, top + 66).lineTo(margin + width, top + 66).lineWidth(1.1).strokeColor("#D0AB73").stroke();
    doc.y = top + 76;
    for (const block of report.blocks) {
      if (block.kind === "page") { doc.addPage(); continue; }
      if (block.kind === "table") { drawTable(block.table); continue; }
      if (block.kind === "chart") {
        room(116);
        const y = doc.y;
        const x = margin + 138;
        doc.image(chart, margin, y, { width: 113 });
        doc.font(boldFont).fontSize(26).fillColor(h(ink)).text(block.occupancy, x, y + 1, { continued: true });
        doc.font(boldFont).fontSize(10).fillColor(h(subdued)).text("   Ocupación");
        doc.font(boldFont).fontSize(11).fillColor(h(ink)).text(block.rate, x, y + 34, { continued: true });
        doc.font(regularFont).fontSize(10).fillColor(h(subdued)).text("   Tarifa promedio por noche");
        block.parts.forEach(({ color, label, value }, index) => {
          const lineY = y + 54 + index * 16;
          doc.roundedRect(x, lineY + 2, 8, 8, 1.5).fill(h(color));
          doc.font(regularFont).fontSize(10).fillColor(h(subdued)).text(label, x + 16, lineY, { continued: true });
          doc.font(boldFont).fillColor(h(ink)).text(`   ${value}`);
        });
        doc.y = y + 116;
        continue;
      }
      doc.font(block.kind === "note" ? regularFont : boldFont).fontSize(block.kind === "heading" ? 14 : 9.5).fillColor(h(block.kind === "note" ? subdued : ink));
      room(doc.heightOfString(block.text, { width }) + (block.kind === "heading" ? 55 : 5));
      if (block.kind === "heading" && doc.y > 54) doc.y += 9;
      doc.text(block.text, margin, doc.y, { width, lineGap: 2 });
      doc.y += 6;
    }
    const pages = doc.bufferedPageRange();
    for (let i = 0; i < pages.count; i++) {
      doc.switchToPage(i);
      const bottom = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;
      doc.font(regularFont).fontSize(9).fillColor(h(subdued))
        .text(`${footerLabel}   —   Página ${i + 1}`, margin, 751, { width, align: "center", lineBreak: false });
      doc.page.margins.bottom = bottom;
    }
    doc.end();
  });
}

export async function exportOwnerReport(data: OwnerReportDetails, format: "docx" | "pdf") {
  const logo = await readFile(path.join(process.cwd(), "public", "brand", "renthome-logo.jpg"));
  const report = ownerReportContent(data);
  const chart = await donutChart(report.chart);
  return format === "docx" ? renderWord(report, logo, chart) : renderPdf(report, logo, chart);
}
