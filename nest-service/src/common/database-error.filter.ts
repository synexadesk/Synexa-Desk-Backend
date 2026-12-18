import { ArgumentsHost, Catch, ExceptionFilter, HttpStatus } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { Response } from 'express';

/**
 * Turns database errors into clear API answers instead of "500 Internal Server Error":
 *   duplicate value      → 409  "Already exists"
 *   row not found        → 404  "Not found"
 *   bad link (FK)        → 400 / 409
 *   CHECK rule broken    → 400  "Invalid value" (+ the rule's name)
 *   null for a required field (e.g. PATCH { "name": null }) → 400
 */
type DbError = Prisma.PrismaClientKnownRequestError | Prisma.PrismaClientUnknownRequestError | Prisma.PrismaClientValidationError;

@Catch(Prisma.PrismaClientKnownRequestError, Prisma.PrismaClientUnknownRequestError, Prisma.PrismaClientValidationError)
export class DatabaseErrorFilter implements ExceptionFilter {
  catch(error: DbError, host: ArgumentsHost) {
    const response = host.switchToHttp().getResponse<Response>();
    const { status, message, detail } = this.translate(error);
    response.status(status).json({ statusCode: status, message, ...(detail ? { detail } : {}) });
  }

  private translate(error: DbError) {
    const text = error.message;
    if (error instanceof Prisma.PrismaClientValidationError) {
      console.error(error.message); // also shows real bugs in our code while developing
      return { status: HttpStatus.BAD_REQUEST, message: 'Invalid value (a required field is empty?)' };
    }
    const check = text.match(/violates check constraint "([^"]+)"/);
    if (check) return { status: HttpStatus.BAD_REQUEST, message: 'Invalid value', detail: check[1] };
    if (/row-level security/.test(text)) return { status: HttpStatus.FORBIDDEN, message: 'Not allowed for this store' };

    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      switch (error.code) {
        case 'P2002':
          return { status: HttpStatus.CONFLICT, message: 'Already exists', detail: String((error.meta?.target as string[] | undefined)?.join(', ') ?? '') };
        case 'P2025':
          return { status: HttpStatus.NOT_FOUND, message: 'Not found' };
        case 'P2003':
          return text.includes('delete')
            ? { status: HttpStatus.CONFLICT, message: 'Still in use, remove what uses it first' }
            : { status: HttpStatus.BAD_REQUEST, message: 'A linked record does not exist', detail: String(error.meta?.field_name ?? '') };
        case 'P2023':
          return { status: HttpStatus.BAD_REQUEST, message: 'Invalid id' };
      }
    }
    console.error(error);
    return { status: HttpStatus.INTERNAL_SERVER_ERROR, message: 'Database error' };
  }
}
