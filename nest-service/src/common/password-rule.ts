import { applyDecorators } from '@nestjs/common';
import { IsString, Matches, MaxLength, MinLength } from 'class-validator';

export const PASSWORD_RULE = 'Use at least 10 characters, with letters and numbers';

/**
 * The rule for every password a person CHOOSES (sign-up, invite, reset, change): at least 10 characters, with a letter and a number.
 * Logging in with an older, shorter password still works: the rule is only checked when a new one is set.
 */
export const StrongPassword = () =>
  applyDecorators(IsString(), MinLength(10, { message: PASSWORD_RULE }), MaxLength(100), Matches(/[A-Za-z]/, { message: PASSWORD_RULE }), Matches(/\d/, { message: PASSWORD_RULE }));
