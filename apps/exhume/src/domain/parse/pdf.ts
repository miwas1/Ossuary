// A PDF's text layer, read in code. It is used to check that a cited snippet is really in the document and to
// scan for hidden instructions (white-on-white text is in the layer even though a person can't see it). It is
// never given to a model: the model reads the PDF itself, as a native document.
import { extractText, getDocumentProxy } from "unpdf";
import { FileTooLargeError, UnsupportedFileError } from "../errors.ts";

export interface TextLayer {
  pages: string[];
  /** False for a scan: no text to check against, so its figures go to the judge. */
  hasText: boolean;
}
const MAX_PAGES = 20;
export async function pdfTextLayer(name: string, bytes: Uint8Array): Promise<TextLayer> {
  try {
    const pdf = await getDocumentProxy(new Uint8Array(bytes));
    if (pdf.numPages > MAX_PAGES) throw new FileTooLargeError(name, `${pdf.numPages} pages`, `${MAX_PAGES} pages`);
    const { text } = await extractText(pdf, { mergePages: false });
    const pages = (Array.isArray(text) ? text : [text]).map((t) => t.replace(/[ \t]+\n/g, "\n"));
    return { pages, hasText: pages.some((p) => p.trim().length > 20) };
  } catch (err) {
    if (err instanceof FileTooLargeError) throw err;
    throw new UnsupportedFileError(name, "the PDF can't be read");
  }
}
