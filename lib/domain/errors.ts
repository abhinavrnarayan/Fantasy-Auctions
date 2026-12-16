import { ZodError } from "zod";

export class AppError extends Error {
  status: number;
  code: string;

  constructor(message: string, status = 400, code = "APP_ERROR") {
    super(message);
    this.name = "AppError";
    this.status = status;
    this.code = code;
  }
}

export function asAppError(error: unknown) {
  if (error instanceof AppError) {
    return error;
  }

  // Zod validation errors — don't expose schema field paths to the client
  if (error instanceof ZodError) {
    // "photoLink" -> "photo link": the field as a person reads it, not the code's name.
    const fieldNames = [...new Set(error.errors
      .map((e) => e.path[e.path.length - 1])
      .filter((part) => typeof part === "string" && part)
      .map((part) => String(part).replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/_/g, " ").toLowerCase()))]
      .join(", ");
    const message = fieldNames
      ? `Please check ${fieldNames}: the value is missing or not valid.`
      : "Some of the details are not valid. Please check them and try again.";
    return new AppError(message, 400, "VALIDATION_ERROR");
  }

  if (error instanceof Error) {
    return new AppError(error.message, 500, "UNEXPECTED_ERROR");
  }

  return new AppError("Unexpected error", 500, "UNEXPECTED_ERROR");
}
