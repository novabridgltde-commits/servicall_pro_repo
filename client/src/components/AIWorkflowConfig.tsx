import { getErrorMessage } from "../types/result";
/**
 * AI WORKFLOW CONFIGURATION - VERSION UNIFIED
 * Panneau de contrôle pour configurer l'IA par métier.
 * ✅ Vision v2 : Script simple, Toggles IA, Sélection métier.
 */

import { useState, useEffect, type ChangeEvent } from "react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Brain,
  Save,
  Wand2,
  Zap,
  ShieldCheck,
  MessageSquare,
  Building2,
  ChevronRight,
  Info,
  Loader2,
} from "lucide-react";
import { trpc, type RouterInputs, type RouterOutputs } from "@/lib/trpc";
import { toast } from "sonner";
import { IndustrySelector } from "./IndustrySelector";
import { useAuth } from "@/_core/hooks/useAuth";
import { useTenant } from "@/contexts/TenantContext";

type BusinessConfigOutput = RouterOutputs["core"]["tenant"]["getBusinessConfig"];
type AICapabilitiesOutput = RouterOutputs["aiAutomation"]["industryConfig"]["getAICapabilities"];
type UpdateBusinessConfigInput = RouterInputs["core"]["tenant"]["updateBusinessConfig"];
type UpdateAICapabilitiesInput = RouterInputs["aiAutomation"]["industryConfig"]["updateAICapabilities"];
type BusinessType = NonNullable<UpdateBusinessConfigInput["businessType"]>;

const BUSINESS_TYPES: BusinessType[] = [
  "restaurant",
  "hotel",
  "real_estate",
  "clinic",
  "ecommerce",
  "artisan",
  "call_center",
  "generic",
];

const isBusinessType = (value: string): value is BusinessType => BUSINESS_TYPES.includes(value as BusinessType);

const DEFAULT_TOGGLES: UpdateAICapabilitiesInput = {
  autoQualify: false,
  autoSchedule: false,
  sentimentAnalysis: false,
  humanHandoff: false,
};

export function AIWorkflowConfig() {
  // ✅ FIX V11.2 : tenantId via TenantContext (cookie servicall_tenant).
  // UserPublicDTO ne contient ni tenantId ni currentTenantId.
  const { user: _user } = useAuth();
  const { tenantId: ctxTenantId, isReady: _tenantReady } = useTenant();
  const tenantId = ctxTenantId ?? undefined;

  const [industryId, setIndustryId] = useState("");
  const [script, setScript] = useState("");
  const [toggles, setToggles] = useState<UpdateAICapabilitiesInput>(DEFAULT_TOGGLES);

  const { data: config, isLoading: isLoadingConfig, refetch: refetchConfig } =
    trpc.core.tenant.getBusinessConfig.useQuery(undefined);

  const { data: aiCaps, isLoading: isLoadingCaps, refetch: refetchCaps } =
    trpc.agentAndIndustry.industryConfig.getAICapabilities.useQuery(undefined);

  const updateConfigMutation = trpc.core.tenant.updateBusinessConfig.useMutation({
    onSuccess: () => {
      toast.success("Configuration métier enregistrée");
      refetchConfig();
    },
    onError: (error) => {
      toast.error(`Erreur : ${getErrorMessage(error)}`);
    },
  });

  const updateCapsMutation = trpc.agentAndIndustry.industryConfig.updateAICapabilities.useMutation({
    onSuccess: () => {
      toast.success("Capacités IA mises à jour");
      refetchCaps();
    },
    onError: (error) => {
      toast.error(`Erreur : ${getErrorMessage(error)}`);
    },
  });

  useEffect(() => {
    if (config) {
      const typedConfig: BusinessConfigOutput = config;
      setIndustryId(typedConfig.businessType ?? "");
      setScript(typedConfig.aiCustomScript ?? "");
    }
  }, [config]);

  useEffect(() => {
    if (aiCaps) {
      const typedCaps: AICapabilitiesOutput = aiCaps;
      setToggles({
        autoQualify: typedCaps.autoQualify,
        autoSchedule: typedCaps.autoSchedule,
        sentimentAnalysis: typedCaps.sentimentAnalysis,
        humanHandoff: typedCaps.humanHandoff,
      });
    }
  }, [aiCaps]);

  const handleSave = () => {
    updateConfigMutation.mutate({
      businessType: isBusinessType(industryId) ? industryId : undefined,
      aiCustomScript: script || undefined,
    });

    updateCapsMutation.mutate(toggles);
  };

  const handleToggleChange = (key: keyof UpdateAICapabilitiesInput, value: boolean) => {
    setToggles((previous) => ({
      ...previous,
      [key]: value,
    }));
  };

  const isLoading = isLoadingConfig || isLoadingCaps;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
      <div className="lg:col-span-2 space-y-6">
        <Card className="border-none shadow-sm bg-white">
          <CardHeader className="border-b border-slate-50">
            <div className="flex items-center justify-between">
              <div>
                <CardTitle className="text-xl font-bold flex items-center gap-2">
                  <Building2 className="w-5 h-5 text-primary" />
                  Identité Métier
                </CardTitle>
                <CardDescription>Sélectionnez votre secteur d'activité pour adapter l'IA</CardDescription>
              </div>
              <Badge variant="outline" className="bg-primary/5 text-primary border-primary/10 font-bold uppercase text-[10px]">
                {industryId ? "Configuré" : "À Définir"}
              </Badge>
            </div>
          </CardHeader>
          <CardContent className="pt-6">
            <IndustrySelector tenantId={tenantId ?? undefined} onIndustrySelected={(id: string) => setIndustryId(id)} />
          </CardContent>
        </Card>

        <Card className="border-none shadow-sm bg-white">
          <CardHeader className="border-b border-slate-50">
            <div className="flex items-center justify-between">
              <div>
                <CardTitle className="text-xl font-bold flex items-center gap-2">
                  <MessageSquare className="w-5 h-5 text-primary" />
                  Script IA (Prompt)
                </CardTitle>
                <CardDescription>Définissez les instructions de l'IA en texte simple</CardDescription>
              </div>
              <Button variant="ghost" size="sm" className="text-primary font-bold gap-1 hover:bg-primary/5">
                <Wand2 className="w-4 h-4" />
                Améliorer par l'IA
              </Button>
            </div>
          </CardHeader>
          <CardContent className="pt-6 space-y-4">
            <div className="bg-blue-500/5 border border-blue-500/20 p-3 rounded-lg flex items-start gap-3">
              <Info className="w-5 h-5 text-blue-500 mt-0.5" />
              <p className="text-xs text-blue-700">
                L'IA utilisera ce script pour guider ses interactions. Soyez clair sur vos objectifs métier.
              </p>
            </div>
            <Textarea
              placeholder="Ex: Tu es un assistant pour un cabinet d'avocats. Ton but est de qualifier les appels entrants en demandant l'objet du dossier et l'urgence..."
              className="min-h-[250px] bg-slate-50 border-none focus-visible:ring-primary text-slate-700 leading-relaxed font-medium"
              value={script}
              onChange={(event: ChangeEvent<HTMLTextAreaElement>) => setScript(event.target.value)}
            />
            <div className="flex items-center gap-2 p-3 bg-amber-50 rounded-lg border border-amber-100">
              <ShieldCheck className="w-4 h-4 text-amber-600" />
              <p className="text-[11px] text-amber-700 font-medium">
                L'IA suivra strictement ces instructions. Évitez les termes techniques complexes.
              </p>
            </div>
          </CardContent>
        </Card>
      </div>

      <div className="space-y-6">
        <Card className="border-none shadow-sm bg-white">
          <CardHeader className="border-b border-slate-50">
            <CardTitle className="text-xl font-bold flex items-center gap-2">
              <Zap className="w-5 h-5 text-primary" />
              Capacités IA Live
            </CardTitle>
            <CardDescription>Activez les modules intelligents</CardDescription>
          </CardHeader>
          <CardContent className="pt-6 space-y-6">
            <div className="space-y-4">
              <div className="flex items-center justify-between p-3 rounded-xl bg-slate-50 border border-slate-100">
                <div className="space-y-0.5">
                  <Label className="text-sm font-bold text-slate-700">Qualification Auto</Label>
                  <p className="text-[10px] text-slate-400">Détecte les intentions d'achat</p>
                </div>
                <Switch checked={Boolean(toggles.autoQualify)} onCheckedChange={(value) => handleToggleChange("autoQualify", value)} />
              </div>

              <div className="flex items-center justify-between p-3 rounded-xl bg-slate-50 border border-slate-100">
                <div className="space-y-0.5">
                  <Label className="text-sm font-bold text-slate-700">Prise de RDV</Label>
                  <p className="text-[10px] text-slate-400">Accès direct au calendrier</p>
                </div>
                <Switch checked={Boolean(toggles.autoSchedule)} onCheckedChange={(value) => handleToggleChange("autoSchedule", value)} />
              </div>

              <div className="flex items-center justify-between p-3 rounded-xl bg-slate-50 border border-slate-100">
                <div className="space-y-0.5">
                  <Label className="text-sm font-bold text-slate-700">Analyse Sentiment</Label>
                  <p className="text-[10px] text-slate-400">Détecte l'urgence et l'humeur</p>
                </div>
                <Switch
                  checked={Boolean(toggles.sentimentAnalysis)}
                  onCheckedChange={(value) => handleToggleChange("sentimentAnalysis", value)}
                />
              </div>

              <div className="flex items-center justify-between p-3 rounded-xl bg-slate-50 border border-slate-100">
                <div className="space-y-0.5">
                  <Label className="text-sm font-bold text-slate-700">Transfert Humain</Label>
                  <p className="text-[10px] text-slate-400">Bascule si l'IA est bloquée</p>
                </div>
                <Switch checked={Boolean(toggles.humanHandoff)} onCheckedChange={(value) => handleToggleChange("humanHandoff", value)} />
              </div>
            </div>

            <div className="pt-4 border-t border-slate-50">
              <Button
                className="w-full bg-primary hover:bg-primary/90 text-white font-bold py-6 rounded-xl shadow-lg shadow-primary/20 gap-2"
                onClick={handleSave}
                disabled={isLoading || updateConfigMutation.isPending || updateCapsMutation.isPending}
              >
                {updateConfigMutation.isPending || updateCapsMutation.isPending ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : (
                  <Save className="w-5 h-5" />
                )}
                Enregistrer la Configuration
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card className="border-none shadow-sm bg-gradient-to-br from-indigo-600 to-violet-700 text-white">
          <CardContent className="pt-6">
            <div className="flex items-center gap-3 mb-4">
              <div className="p-2 bg-white/20 rounded-lg">
                <Brain className="w-5 h-5 text-white" />
              </div>
              <h4 className="font-bold">Mode Autonome</h4>
            </div>
            <p className="text-xs text-indigo-100 leading-relaxed mb-6">
              L'IA travaille seule en arrière-plan. Vous n'avez qu'à observer les résultats dans le tableau de bord.
            </p>
            <Button variant="secondary" className="w-full bg-white text-indigo-700 font-bold hover:bg-indigo-50 gap-2">
              Voir les rapports
              <ChevronRight className="w-4 h-4" />
            </Button>
          </CardContent>
        </Card>
      </div>
    </div>
  );
}
