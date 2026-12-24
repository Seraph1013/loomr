export class MfError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = "MfError";
    this.code = code;
  }
}
