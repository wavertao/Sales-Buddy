import JSZip from 'jszip';

const escapeXml = (value: string) => value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
  .replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#13;');
const xmlNs = 'http://schemas.openxmlformats.org/';
const spreadsheetNs = xmlNs + 'spreadsheetml/2006/main';
const officeRels = xmlNs + 'officeDocument/2006/relationships';
const packageRels = xmlNs + 'package/2006/relationships';

export async function writeSingleSheetXlsx(sheetName: string, rows: readonly (readonly string[])[]) {
  const zip = new JSZip();
  zip.file('[Content_Types].xml',
    '<Types xmlns="' + xmlNs + 'package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
    '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>');
  const relationships = (kind: string, target: string) =>
    '<Relationships xmlns="' + packageRels + '"><Relationship Id="rId1" Type="' + officeRels + '/' + kind + '" Target="' + target + '"/></Relationships>';
  zip.file('_rels/.rels', relationships('officeDocument', 'xl/workbook.xml'));
  zip.file('xl/_rels/workbook.xml.rels', relationships('worksheet', 'worksheets/sheet1.xml'));
  zip.file('xl/workbook.xml', '<workbook xmlns="' + spreadsheetNs + '" xmlns:r="' + officeRels + '"><sheets><sheet name="' + escapeXml(sheetName) + '" sheetId="1" r:id="rId1"/></sheets></workbook>');
  const sheetRows = rows.map((cells, index) => '<row r="' + (index + 1) + '">' + cells.map((value, columnIndex) =>
    '<c r="' + String.fromCharCode(65 + columnIndex) + (index + 1) + '" t="inlineStr"><is><t xml:space="preserve">' +
    escapeXml(value) + '</t></is></c>').join('') + '</row>').join('');
  zip.file('xl/worksheets/sheet1.xml', '<worksheet xmlns="' + spreadsheetNs + '"><sheetData>' + sheetRows + '</sheetData></worksheet>');
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}
