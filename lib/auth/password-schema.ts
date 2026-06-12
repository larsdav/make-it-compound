import { z } from "zod";
import {
  PASSWORD_MIN_LENGTH,
  PASSWORD_MAX_LENGTH,
  passwordMeetsPolicy,
} from "@/lib/auth/password-policy";

/**
 * Server-side validation for a NEW account password — shared by
 * setPasswordAction (Settings → Security) and signupWithPassword.
 * Sign-IN deliberately does not use this (existing passwords set under an
 * older policy must keep working).
 */
export const accountPasswordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH, "Use more than 10 characters.")
  .max(PASSWORD_MAX_LENGTH, "That's longer than we can store — keep it under 256 characters.")
  .refine(passwordMeetsPolicy, {
    message: "Include a lowercase letter, an uppercase letter, a number, and a symbol.",
  })
  // Block the laziest passwords without a full zxcvbn dependency.
  .refine((p) => !/^(.)\1+$/.test(p), { message: "Pick something less repetitive." })
  .refine((p) => !/^(password|compound|makeitcompound|1234567890|qwertyuiop)/i.test(p), {
    message: "That password is too guessable — pick something unique.",
  });
