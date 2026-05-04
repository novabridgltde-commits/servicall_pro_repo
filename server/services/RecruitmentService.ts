/**
 * Service de Recrutement Amélioré
 * Gestion des CVs, offres d'emploi, matching IA, RDV et exigences client
 */
import OpenAI from 'openai';
import { AI_MODEL } from '../_core/aiModels';
import { getDbInstance } from "../db";
import { 
  candidateInterviews,
  recruitmentJobRequirements,
  recruitmentRdvSlots,
  jobOffers,
} from "../../drizzle/schema";
import { eq, and, desc } from "drizzle-orm";
import { getOpenAIClient } from "../_core/openaiClient";
import { logger } from "../infrastructure/logger";
import { sendEmail } from "./notificationService";

export interface CVParseResult {
  skills: string[];
  experience: { title: string; company: string; duration: string; description?: string }[];
  education: { degree: string; institution: string; year?: string }[];
  languages: string[];
  summary?: string;
  yearsOfExperience?: number;
  salary?: string;
  availability?: string;
  location?: string;
}

export interface MatchingResult {
  matchingScore: number;
  skillsMatch: number;
  experienceMatch: number;
  educationMatch: number;
  salaryMatch: number;
  overallFit: "excellent" | "good" | "fair" | "poor";
  strengths: string[];
  gaps: string[];
}

export interface AIGeneratedProfile {
  requiredSkills: string[];
  preferredSkills: string[];
  minExperience: number;
  educationLevel: string;
  personalityTraits: string[];
  dealBreakers: string[];
  salaryRange?: string;
  contractType?: string;
  workMode?: string;
  keywords: string[];
  scoringCriteria: {
    criterion: string;
    weight: number;
    description: string;
  }[];
}

export class RecruitmentService {
  private openai: OpenAI;

  constructor() {
    this.openai = getOpenAIClient();
  }

  /**
   * Parser un CV en base64 et extraire les informations
   */
  async parseCV(cvBase64: string, fileName: string): Promise<CVParseResult> {
    try {
      logger.info("[Recruitment] Parsing CV", { fileName });

      const systemPrompt = `Tu es un expert en analyse de CV. Extrais les informations suivantes du CV fourni en format JSON:
- skills: array de compétences
- experience: array d'objets {title, company, duration, description}
- education: array d'objets {degree, institution, year}
- languages: array de langues
- summary: résumé du profil
- yearsOfExperience: nombre d'années
- salary: salaire attendu si mentionné
- availability: disponibilité si mentionnée
- location: localisation si mentionnée

Réponds UNIQUEMENT avec du JSON valide, sans texte supplémentaire.`;

      const response = await this.openai.chat.completions.create({
        model: AI_MODEL.DEFAULT,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: `Analyse ce CV (base64): ${cvBase64.substring(0, 100)})...` },
        ],
        temperature: 0.3,
        max_tokens: 2000,
        response_format: { type: "json_object" }
      });

      const content = response.choices[0]?.message?.content || "{}";
      const parsed = JSON.parse(content);

      return {
        skills: parsed.skills || [],
        experience: parsed.experience || [],
        education: parsed.education || [],
        languages: parsed.languages || [],
        summary: parsed.summary,
        yearsOfExperience: parsed.yearsOfExperience,
        salary: parsed.salary,
        availability: parsed.availability,
        location: parsed.location,
      };
    } catch (error: unknown) {
      logger.error("[Recruitment] Failed to parse CV", { error });
      throw error;
    }
  }

  /**
   * Générer un profil idéal basé sur les exigences du client
   */
  async generateProfileFromRequirements(
    tenantId: number,
    jobTitle: string,
    clientRequirements: string
  ): Promise<AIGeneratedProfile> {
    try {
      logger.info("[Recruitment] Generating ideal profile", { jobTitle, tenantId });

      const systemPrompt = `Tu es un expert en recrutement et en définition de profils candidats. 
Basé sur les exigences du client, génère un profil candidat idéal en JSON avec les champs demandés.
Réponds UNIQUEMENT avec du JSON valide.`;

      const response = await this.openai.chat.completions.create({
        model: AI_MODEL.DEFAULT,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: `Poste: ${jobTitle}\n\nExigences du client:\n${clientRequirements}` },
        ],
        temperature: 0.7,
        max_tokens: 2500,
        response_format: { type: "json_object" }
      });

      const content = response.choices[0]?.message?.content || "{}";
      return JSON.parse(content) as AIGeneratedProfile;
    } catch (error: unknown) {
      logger.error("[Recruitment] Failed to generate profile", { error });
      throw error;
    }
  }

  /**
   * Matcher un candidat avec une offre d'emploi
   */
  async matchCandidateWithJob(
    tenantId: number,
    candidateCV: CVParseResult,
    jobProfile: AIGeneratedProfile
  ): Promise<MatchingResult> {
    try {
      logger.info("[Recruitment] Matching candidate with job", { tenantId });

      const systemPrompt = `Tu es un expert en matching candidat-poste. Analyse le candidat et le profil idéal.
Réponds avec un JSON contenant le matchingScore, skillsMatch, etc.
Réponds UNIQUEMENT avec du JSON valide.`;

      const response = await this.openai.chat.completions.create({
        model: AI_MODEL.DEFAULT,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: `CV du candidat:\n${JSON.stringify(candidateCV, null, 2)}\n\nProfil idéal:\n${JSON.stringify(jobProfile, null, 2)}` },
        ],
        temperature: 0.5,
        max_tokens: 1500,
        response_format: { type: "json_object" }
      });

      const content = response.choices[0]?.message?.content || "{}";
      return JSON.parse(content) as MatchingResult;
    } catch (error: unknown) {
      logger.error("[Recruitment] Failed to match candidate", { error });
      throw error;
    }
  }

  /**
   * Créer une offre d'emploi
   */
  async createJobOffer(data: {
    tenantId: number;
    title: string;
    description: string;
    department?: string;
    location?: string;
    salaryRange?: string;
    contractType?: string;
    skillsRequired?: string[];
    experienceYears?: number;
    educationLevel?: string;
    remoteWork?: string;
    priority?: string;
    positionsCount?: number;
  }): Promise<typeof jobOffers.$inferSelect> {
    try {
      const db = getDbInstance();
      if (!db) throw new Error("Database not available");

      logger.info("[Recruitment] Creating job offer", { tenantId: data.tenantId, title: data.title });

      const result = await db.insert(jobOffers).values({
        tenantId: data.tenantId,
        title: data.title,
        description: data.description,
        department: data.department || null,
        location: data.location || null,
        salaryRange: data.salaryRange || null,
        contractType: data.contractType || null,
        skillsRequired: data.skillsRequired || [],
        experienceYears: data.experienceYears || null,
        educationLevel: data.educationLevel || null,
        remoteWork: data.remoteWork || null,
        priority: data.priority || 'medium',
        positionsCount: data.positionsCount || 1,
        isActive: true,
      }).returning();

      return result[0];
    } catch (error: unknown) {
      logger.error("[Recruitment] Failed to create job offer", { error });
      throw error;
    }
  }

  /**
   * Mettre à jour une offre d'emploi
   */
  async updateJobOffer(jobOfferId: number, tenantId: number, data: Record<string, unknown>): Promise<typeof jobOffers.$inferSelect> {
    try {
      const db = getDbInstance();
      if (!db) throw new Error("Database not available");

      logger.info("[Recruitment] Updating job offer", { jobOfferId, tenantId });

      const result = await db.update(jobOffers)
        .set({
          ...data,
          updatedAt: new Date(),
        })
        .where(and(
          eq(jobOffers.id, jobOfferId),
          eq(jobOffers.tenantId, tenantId)
        ))
        .returning();

      return result[0];
    } catch (error: unknown) {
      logger.error("[Recruitment] Failed to update job offer", { error });
      throw error;
    }
  }

  /**
   * Récupérer les offres d'emploi
   */
  async getJobOffers(tenantId: number, filters?: Record<string, unknown>): Promise<(typeof jobOffers.$inferSelect)[]> {
    try {
      const db = getDbInstance();
      if (!db) throw new Error("Database not available");

      const conditions = [
        eq(jobOffers.tenantId, tenantId),
        eq(jobOffers.isActive, true),
      ];

      if (filters?.priority) {
        conditions.push(eq(jobOffers.priority, filters.priority));
      }

      return await db.select()
        .from(jobOffers)
        .where(and(...conditions))
        .orderBy(desc(jobOffers.createdAt));
    } catch (error: unknown) {
      logger.error("[Recruitment] Failed to get job offers", { error });
      throw error;
    }
  }

  /**
   * Créer une exigence client et générer le profil IA
   */
  async createJobRequirement(data: {
    tenantId: number;
    jobOfferId?: number;
    title: string;
    clientRequirementsRaw: string;
  }): Promise<Record<string, unknown>> {
    try {
      const db = getDbInstance();
      if (!db) throw new Error("Database not available");

      logger.info("[Recruitment] Creating job requirement", { tenantId: data.tenantId });

      const aiProfile = await this.generateProfileFromRequirements(
        data.tenantId,
        data.title,
        data.clientRequirementsRaw
      );

      const result = await db.insert(recruitmentJobRequirements).values({
        tenantId: data.tenantId,
        jobOfferId: data.jobOfferId || null,
        title: data.title,
        clientRequirementsRaw: data.clientRequirementsRaw,
        aiGeneratedProfile: aiProfile as Record<string, unknown>,
        isActive: true,
      }).returning();

      return result[0];
    } catch (error: unknown) {
      logger.error("[Recruitment] Failed to create job requirement", { error });
      throw error;
    }
  }

  // ══════════════════════════════════════════════════════════════
  // MÉTHODES AJOUTÉES — P0 Fix: suppression des (service
  // ══════════════════════════════════════════════════════════════

  async chatWithAI(
    requirementId: number,
    tenantId: number,
    message: string
  ): Promise<{ reply: string; context?: Record<string, unknown> }> {
    try {
      const requirement = await getDbInstance()
        .select()
        .from(recruitmentJobRequirements)
        .where(and(
          eq(recruitmentJobRequirements.id, requirementId),
          eq(recruitmentJobRequirements.tenantId, tenantId)
        ))
        .limit(1);

      if (!requirement[0]) throw new Error('Requirement not found');

      const systemPrompt = `Tu es un assistant RH expert. Aide le recruteur à affiner son profil de poste basé sur: ${requirement[0].title}`;

      const completion = await this.openai.chat.completions.create({
        model: AI_MODEL,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: message },
        ],
        temperature: 0.7,
        max_tokens: 1000,
      });

      return {
        reply: completion.choices[0]?.message?.content ?? '',
      };
    } catch (error: unknown) {
      logger.error('[Recruitment] chatWithAI failed', { error });
      throw error;
    }
  }

  async createRdvSlot(data: {
    tenantId: number;
    slotDate: Date;
    slotDuration?: number;
    assignedTo?: string;
    interviewType?: 'phone' | 'video' | 'in_person';
    notes?: string;
  }): Promise<typeof recruitmentRdvSlots.$inferSelect> {
    const db = getDbInstance();
    const result = await db.insert(recruitmentRdvSlots).values({
      tenantId: data.tenantId,
      slotDate: data.slotDate,
      slotDuration: data.slotDuration ?? 60,
      assignedTo: data.assignedTo ?? null,
      interviewType: data.interviewType ?? 'video',
      notes: data.notes ?? null,
      isAvailable: true,
    }).returning();
    return result[0]!;
  }

  async getAvailableSlots(
    tenantId: number,
    fromDate: Date,
    toDate: Date
  ): Promise<(typeof recruitmentRdvSlots.$inferSelect)[]> {
    const { gte, lte } = await import('drizzle-orm');
    return getDbInstance()
      .select()
      .from(recruitmentRdvSlots)
      .where(and(
        eq(recruitmentRdvSlots.tenantId, tenantId),
        eq(recruitmentRdvSlots.isAvailable, true),
        gte(recruitmentRdvSlots.slotDate, fromDate),
        lte(recruitmentRdvSlots.slotDate, toDate),
      ));
  }

  async bookRdvSlot(
    slotId: number,
    tenantId: number,
    interviewId: number
  ): Promise<typeof recruitmentRdvSlots.$inferSelect> {
    const result = await getDbInstance()
      .update(recruitmentRdvSlots)
      .set({ isAvailable: false, interviewId })
      .where(and(
        eq(recruitmentRdvSlots.id, slotId),
        eq(recruitmentRdvSlots.tenantId, tenantId)
      ))
      .returning();
    if (!result[0]) throw new Error('Slot not found or already booked');
    return result[0];
  }

  async sendCandidateToClient(
    interviewId: number,
    tenantId: number,
    clientEmail: string
  ): Promise<void> {
    const db = getDbInstance();
    const interview = await db
      .select()
      .from(candidateInterviews)
      .where(and(
        eq(candidateInterviews.id, interviewId),
        eq(candidateInterviews.tenantId, tenantId)
      ))
      .limit(1);

    if (!interview[0]) throw new Error('Interview not found');

    await sendEmail({
      to: clientEmail,
      subject: 'Candidature à examiner',
      text: 'Un candidat a été sélectionné pour le poste. Veuillez consulter son profil.',
      html: `<p>Bonjour,</p><p>Un candidat a été sélectionné pour le poste. Veuillez consulter son profil.</p>`,
      tenantId,
    });

    await db.update(candidateInterviews)
      .set({ status: 'sent_to_client' })
      .where(eq(candidateInterviews.id, interviewId));
  }

  async updateClientDecision(
    interviewId: number,
    tenantId: number,
    decision: 'accepted' | 'rejected' | 'pending',
    feedback?: string
  ): Promise<typeof candidateInterviews.$inferSelect> {
    const result = await getDbInstance()
      .update(candidateInterviews)
      .set({
        clientDecision: decision,
        clientFeedback: feedback ?? null,
        status: decision === 'accepted' ? 'accepted' : decision === 'rejected' ? 'rejected' : 'pending',
      })
      .where(and(
        eq(candidateInterviews.id, interviewId),
        eq(candidateInterviews.tenantId, tenantId)
      ))
      .returning();
    if (!result[0]) throw new Error('Interview not found');
    return result[0];
  }

  async getRecruitmentStats(
    tenantId: number,
    filters?: { businessType?: string }
  ): Promise<{
    totalCandidates: number;
    totalInterviews: number;
    acceptedCount: number;
    rejectedCount: number;
    pendingCount: number;
    averageMatchScore: number;
  }> {
    const { count, avg, sql } = await import('drizzle-orm');
    const db = getDbInstance();

    const [statsResult] = await db
      .select({
        total: count(candidateInterviews.id),
        accepted: count(sql`CASE WHEN ${candidateInterviews.clientDecision} = 'accepted' THEN 1 END`),
        rejected: count(sql`CASE WHEN ${candidateInterviews.clientDecision} = 'rejected' THEN 1 END`),
        pending: count(sql`CASE WHEN ${candidateInterviews.clientDecision} = 'pending' OR ${candidateInterviews.clientDecision} IS NULL THEN 1 END`),
        avgScore: avg(candidateInterviews.aiScore),
      })
      .from(candidateInterviews)
      .where(eq(candidateInterviews.tenantId, tenantId));

    return {
      totalCandidates: Number(statsResult?.total ?? 0),
      totalInterviews: Number(statsResult?.total ?? 0),
      acceptedCount: Number(statsResult?.accepted ?? 0),
      rejectedCount: Number(statsResult?.rejected ?? 0),
      pendingCount: Number(statsResult?.pending ?? 0),
      averageMatchScore: Number(statsResult?.avgScore ?? 0),
    };
  }

}

export const recruitmentService = new RecruitmentService();