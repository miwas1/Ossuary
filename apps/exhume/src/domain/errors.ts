// Typed errors for Exhume. Each maps to a message the screen shows; none leaves a comparison half-written.
// Each class names itself in `name`, because a minified production build renames classes and traces, logs and
// Bones read the class from `name`.
import { OssuaryError } from "@ossuary/skeleton";

export class UnsupportedFileError extends OssuaryError {
  override name = "UnsupportedFileError";
  constructor(name: string, why: string) {
    super("unsupported_file", `${name}: ${why}. Exhume reads PDF, .eml, .xlsx and .csv files.`);
  }
}
export class FileTooLargeError extends OssuaryError {
  override name = "FileTooLargeError";
  constructor(name: string, what: string, limit: string) {
    super("file_too_large", `${name}: ${what} is over the limit of ${limit}.`);
  }
}
export class FixtureError extends OssuaryError {
  override name = "FixtureError";
  constructor(message: string) {
    super("fixture", message);
  }
}
export class ExtractionUnavailableError extends OssuaryError {
  override name = "ExtractionUnavailableError";
  constructor(name: string) {
    super("extraction_unavailable", `${name}: the fake provider has no scripted extraction for this document. Upload one of the demo quotes, or set a model key.`);
  }
}
