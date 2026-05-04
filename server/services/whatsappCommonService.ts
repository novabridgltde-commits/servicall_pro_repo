/**
 * WHATSAPP COMMON COMMUNICATION SERVICE
 * ─────────────────────────────────────────────────────────────
 * Service unifié pour l'envoi de messages WhatsApp via Meta ou Twilio.
 * ✅ FIX P1: Vérification systématique du consentement (Opt-out)
 * ✅ FIX P2: Vérification des quotas d'utilisation
 */

import { logger } from "../infrastructure/logger";
import { getDbInstance } from "../db";
import { communicationConsents, usageQuotas } from "../../drizzle/schema";
import { and, eq, sql } from "drizzle-orm";

export interface WhatsAppConfig {
  tenantId: number; // Requis pour quotas et consentement
  wabaPhoneNumberId?: string;
  wabaAccessToken?: string;
  twilioSid?: string;
  twilioToken?: string;
  twilioPhone?: string;
}

/**
 * Vérifie si le destinataire a révoqué son consentement (Opt-out)
 */
async function checkConsent(tenantId: number, phoneNumber: string): Promise<boolean> {
  const db = getDbInstance();
  if (!db) return true; // Fail-safe: autoriser si DB indisponible (à discuter selon criticité)

  const consent = await db
    .select()
    .from(communicationConsents)
    .where(and(
      eq(communicationConsents.tenantId, tenantId),
      eq(communicationConsents.phoneNumber, phoneNumber),
      eq(communicationConsents.channel, "whatsapp")
    ))
    .limit(1);

  return consent.length === 0 || consent[0].status === "opt-in";
}

/**
 * Vérifie et incrémente le quota d'utilisation
 */
async function checkAndIncrementQuota(tenantId: number): Promise<boolean> {
  const db = getDbInstance();
  if (!db) return true;

  // 1. Vérifier le quota
  const quota = await db
    .select()
    .from(usageQuotas)
    .where(and(
      eq(usageQuotas.tenantId, tenantId),
      eq(usageQuotas.resourceType, "whatsapp_messages")
    ))
    .limit(1);

  if (quota.length > 0) {
    if (quota[0].currentUsage >= quota[0].limit) {
      logger.warn("[WhatsAppCommon] Quota exceeded for tenant", { tenantId, limit: quota[0].limit });
      return false;
    }

    // 2. Incrémenter (atomique)
    await db.update(usageQuotas)
      .set({ currentUsage: sql`${usageQuotas.currentUsage} + 1` })
      .where(eq(usageQuotas.id, quota[0].id));
  } else {
    // Créer un quota par défaut si inexistant (ex: 100 messages)
    await db.insert(usageQuotas).values({
      tenantId,
      resourceType: "whatsapp_messages",
      limit: 100,
      currentUsage: 1,
    });
  }

  return true;
}

/**
 * Envoie un message WhatsApp en utilisant le meilleur provider disponible (Meta > Twilio)
 */
export async function sendWhatsAppUnified(
  to: string,
  message: string,
  config: WhatsAppConfig
): Promise<boolean> {
  const cleanPhone = to.replace(/^\+/, "").replace(/\s/g, "");

  // 1. Vérification Consentement (P1)
  const hasConsent = await checkConsent(config.tenantId, cleanPhone);
  if (!hasConsent) {
    logger.warn("[WhatsAppCommon] Message blocked: User opted-out", { to, tenantId: config.tenantId });
    return false;
  }

  // 2. Vérification Quota (P2)
  const quotaOk = await checkAndIncrementQuota(config.tenantId);
  if (!quotaOk) {
    return false;
  }

  // 3. Meta WhatsApp Business API (Priorité : moins cher, plus direct)
  if (config.wabaPhoneNumberId && config.wabaAccessToken) {
    try {
      const res = await fetch(
        `https://graph.facebook.com/v21.0/${config.wabaPhoneNumberId}/messages`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${config.wabaAccessToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            messaging_product: "whatsapp",
            to: cleanPhone,
            type: "text",
            text: { body: message },
          }),
        }
      );
      if (res.ok) {
        logger.info("[WhatsAppCommon] Message sent via Meta API", { to });
        return true;
      }
      const err = await res.text();
      logger.warn("[WhatsAppCommon] Meta API error", { err, status: res.status });
    } catch (err: unknown) {
      logger.error("[WhatsAppCommon] Meta API exception", { err });
    }
  }

  // 4. Twilio WhatsApp (Fallback)
  if (config.twilioSid && config.twilioToken && config.twilioPhone) {
    try {
      const twilio = await import("twilio");
      const client = twilio.default(config.twilioSid, config.twilioToken);
      await client.messages.create({
        from: `whatsapp:${config.twilioPhone}`,
        to: `whatsapp:${to}`,
        body: message,
      });
      logger.info("[WhatsAppCommon] Message sent via Twilio", { to });
      return true;
    } catch (err: unknown) {
      logger.error("[WhatsAppCommon] Twilio exception", { err });
    }
  }

  logger.warn("[WhatsAppCommon] No provider configured for sending", { to });
  return false;
}
