/**
 * TWILIO WHATSAPP WEBHOOK AUTH MIDDLEWARE
 * ─────────────────────────────────────────────────────────────
 * Protège la route POST /api/webhooks/whatsapp/twilio :
 *  - Vérifie la présence du header X-Twilio-Signature (validation HMAC via TwilioValidator)
 *  - Vérifie la présence d'un MessageSid dans le payload
 *  - Retourne 403 si l'une des deux vérifications échoue
 *
 * NB : Le handler existant n'est pas modifié, ce middleware est attaché AVANT lui.
 */

import type { NextFunction, Request, RequestHandler, Response } from "express";
import { TwilioValidator } from "../services/twilioValidator";
import { logger } from "../infrastructure/logger";

export const twilioWhatsappAuth: RequestHandler = (
  req: Request,
  res: Response,
  next: NextFunction,
): void => {
  // Bypass uniquement en environnement de test pour rester aligné avec /api/twilio
  if (process.env["NODE_ENV"] === "test") {
    next();
    return;
  }

  const body = (req.body ?? {}) as Record<string, unknown>;
  const messageSid = typeof body["MessageSid"] === "string" ? (body["MessageSid"] as string).trim() : "";

  if (!messageSid) {
    logger.warn("[WhatsApp/Twilio] Webhook rejeté : MessageSid manquant");
    res.status(403).json({ error: "Forbidden: MessageSid missing" });
    return;
  }

  if (!TwilioValidator.validateSignature(req)) {
    logger.warn("[WhatsApp/Twilio] Webhook rejeté : signature X-Twilio-Signature invalide", {
      messageSid,
    });
    res.status(403).json({ error: "Forbidden: Invalid Twilio Signature" });
    return;
  }

  next();
};

export default twilioWhatsappAuth;
