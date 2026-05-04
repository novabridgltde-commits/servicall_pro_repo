import { getErrorMessage } from "../types/result";
/**
 * B2CLeadExtraction.tsx
 * ─────────────────────────────────────────────────────────────────────────────
 * Vrai moteur B2C style iQualif — recherche de particuliers qualifiés
 * par critères sociodémographiques (âge, revenus, CSP, logement, famille)
 * et potentiel par secteur (immobilier, assurance, énergie, auto, etc.)
 *
 * Sources : INSEE, DGFiP, data.gouv.fr (données agrégées anonymes)
 * RGPD : Profils statistiques représentatifs — aucune donnée nominative réelle
 * ─────────────────────────────────────────────────────────────────────────────
 */

import { useState } from "react";
import { trpc } from "@/lib/trpc";
import type { RouterOutputs } from "@/lib/trpc";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Tabs, TabsContent, TabsList, TabsTrigger,
} from "@/components/ui/tabs";
import { Users, Target, TrendingUp, MapPin, Download, Filter,
  Loader2, CheckCircle2, BarChart3, Home, Euro, UserCheck,
  Briefcase, Heart, Zap, ChevronDown, ChevronUp, Info,
  Star, AlertCircle, Phone, User,
 } from 'lucide-react';
import { cn } from "@/lib/utils";
import { toast } from "sonner";

// ── Types ────────────────────────────────────────────────────────────────────

type B2CProfile = RouterOutputs["aiAutomation"]["b2cLeadExtraction"]["search"]["results"][number];
type CriteriaOutput = RouterOutputs["aiAutomation"]["b2cLeadExtraction"]["getCriteria"];

type AgeRange = "18-25" | "26-35" | "36-45" | "46-55" | "56-65" | "65+";
type IncomeLevel = "modeste" | "intermediaire" | "confortable" | "aise" | "fortune";
type CSP = "agriculteur" | "artisan_commercant" | "cadre_profession_liberale" |
  "profession_intermediaire" | "employe" | "ouvrier" | "retraite" | "sans_emploi";
type HousingType = "proprietaire" | "locataire" | "hlm" | "autre";
type FamilyStatus = "celibataire" | "en_couple" | "famille" | "senior_seul";

// ── Helpers visuels ──────────────────────────────────────────────────────────

const INCOME_COLORS: Record<IncomeLevel, string> = {
  modeste:       "bg-red-100 text-red-700 border-red-200",
  intermediaire: "bg-orange-100 text-orange-700 border-orange-200",
  confortable:   "bg-yellow-100 text-yellow-700 border-yellow-200",
  aise:          "bg-green-100 text-green-700 border-green-200",
  fortune:       "bg-purple-100 text-purple-700 border-purple-200",
};

const INCOME_LABELS: Record<IncomeLevel, string> = {
  modeste: "Modeste", intermediaire: "Intermédiaire", confortable: "Confortable",
  aise: "Aisé", fortune: "Fortuné",
};

const QUAL_COLORS: Record<string, string> = {
  chaud:  "bg-red-500",
  tiede:  "bg-orange-400",
  froid:  "bg-blue-400",
};

const VERTICAL_ICONS: Record<string, string> = {
  immobilier: "🏠", assurance: "🛡️", energie_renovation: "⚡",
  automobile: "🚗", credit_finance: "💳", sante_mutuelle: "🏥",
  formation_emploi: "📚", voyage_loisirs: "✈️", ecommerce_mode: "🛒",
};

const VERTICAL_LABELS: Record<string, string> = {
  immobilier: "Immobilier", assurance: "Assurance", energie_renovation: "Énergie/Réno",
  automobile: "Auto", credit_finance: "Crédit", sante_mutuelle: "Santé",
  formation_emploi: "Formation", voyage_loisirs: "Voyage", ecommerce_mode: "E-commerce",
};

const CSP_LABELS: Record<CSP, string> = {
  cadre_profession_liberale: "Cadre / Prof. lib.", profession_intermediaire: "Prof. intermédiaire",
  employe: "Employé", ouvrier: "Ouvrier", artisan_commercant: "Artisan/Commerçant",
  agriculteur: "Agriculteur", retraite: "Retraité", sans_emploi: "Sans emploi",
};

const HOUSING_LABELS: Record<HousingType, string> = {
  proprietaire: "Propriétaire 🏠", locataire: "Locataire 🔑", hlm: "HLM 🏢", autre: "Autre",
};

function ScoreBar({ score, color }: { score: number; color?: string }) {
  return (
    <div>
      {/* ⚠️ Disclaimer légal B2C */}
      <div className="mb-4 p-3 rounded-lg border border-amber-200 bg-amber-50 text-amber-800 text-sm flex items-start gap-2">
        <span className="text-lg leading-none mt-0.5">⚠️</span>
        <div>
          <strong>Module Segmentation &amp; Ciblage B2C</strong> — Les profils générés sont des données
          statistiques anonymes (INSEE/RGPD). Conçus pour la segmentation d&apos;audience
          et le ciblage marketing. <strong>Non destinés au démarchage téléphonique direct.</strong>
        </div>
      </div>
    <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
      <div
        className={cn("h-full rounded-full transition-all", color ?? "bg-violet-500")}
        style={{ width: `${score}%` }}
      />
    </div>
    </div>
  );
}

// ── Carte de profil B2C ──────────────────────────────────────────────────────

function B2CProfileCard({
  profile, selected, onToggle, showDetails,
}: {
  profile: B2CProfile;
  selected: boolean;
  onToggle: () => void;
  showDetails: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const topInterest = profile.interests[0];

  return (
    <div
      className={cn(
        "relative rounded-xl border-2 transition-all cursor-pointer select-none",
        selected ? "border-violet-500 bg-violet-50/50 shadow-sm" : "border-slate-200 hover:border-slate-300",
        profile.qualificationLabel === "chaud" && "border-l-4 border-l-red-400",
        profile.qualificationLabel === "tiede" && "border-l-4 border-l-orange-400",
      )}
      onClick={onToggle}
    >
      {/* Header */}
      <div className="p-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2">
            {/* Checkbox */}
            <div className={cn(
              "w-4 h-4 rounded border-2 flex items-center justify-center flex-shrink-0 transition-all",
              selected ? "border-violet-500 bg-violet-500" : "border-slate-300"
            )}>
              {selected && <CheckCircle2 size={10} className="text-white" />}
            </div>

            {/* Score badge */}
            <div className="flex items-center gap-1.5">
              <div className={cn("w-2 h-2 rounded-full", QUAL_COLORS[profile.qualificationLabel])} />
              <span className="text-xs font-black text-slate-700">{profile.qualificationScore}/100</span>
            </div>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap justify-end">
            <Badge variant="outline" className="text-[10px] h-4.5 bg-violet-100 text-violet-700 border-violet-200">
              {profile.firstName} {profile.lastName}
            </Badge>
            <Badge variant="outline" className={cn("text-[10px] h-4.5", INCOME_COLORS[profile.incomeLevel as IncomeLevel])}>
              {INCOME_LABELS[profile.incomeLevel as IncomeLevel]}
            </Badge>
            <Badge variant="outline" className="text-[10px] h-4.5 bg-slate-50">
              {profile.ageRange} ans
            </Badge>
          </div>
        </div>

        {/* Infos principales */}
        <div className="mt-2 space-y-1">
          <div className="flex items-center gap-1.5 text-xs text-slate-600">
            <User size={10} className="text-violet-500 flex-shrink-0" />
            <span className="font-bold text-slate-800">{profile.firstName} {profile.lastName}</span>
          </div>

          <div className="flex items-center gap-1.5 text-xs text-slate-600">
            <Phone size={10} className="text-green-500 flex-shrink-0" />
            <span className="font-bold text-slate-700">{profile.phone}</span>
          </div>

          <div className="flex items-center gap-1.5 text-xs text-slate-600">
            <MapPin size={10} className="text-slate-400 flex-shrink-0" />
            <span className="font-semibold">{profile.address}, {profile.ville}</span>
            <span className="text-slate-400">{profile._codePostal}</span>
            <Badge variant="outline" className="text-[9px] h-3.5 bg-slate-50 text-slate-500">
              {profile.densite}
            </Badge>
          </div>

          <div className="flex items-center gap-1.5 text-xs text-slate-600">
            <Briefcase size={10} className="text-slate-400 flex-shrink-0" />
            <span>{CSP_LABELS[profile.csp as CSP]}</span>
          </div>

          <div className="flex items-center gap-1.5 text-xs text-slate-600">
            <Home size={10} className="text-slate-400 flex-shrink-0" />
            <span>{HOUSING_LABELS[profile.housingType as HousingType]}</span>
            <span className="text-slate-400">·</span>
            <span>{profile.familyStatus === "famille" ? `Famille (${profile.nbEnfants} enf.)` :
              profile.familyStatus === "senior_seul" ? "Senior seul(e)" :
              profile.familyStatus.replace("_", " ")}</span>
          </div>

          <div className="flex items-center gap-1.5 text-xs">
            <Euro size={10} className="text-green-500 flex-shrink-0" />
            <span className="font-semibold text-green-700">
              {profile.revenuMedianAnnuel.toLocaleString("fr-FR")}€/an
            </span>
            <span className="text-slate-400 text-[10px]">
              ({Math.round(profile.revenuMedianAnnuel / 12).toLocaleString("fr-FR")}€/mois)
            </span>
          </div>
        </div>

        {/* Top intérêt + vertical */}
        {topInterest && (
          <div className="mt-2 flex items-center gap-2">
            <div className="flex-1">
              <div className="flex items-center justify-between mb-0.5">
                <span className="text-[10px] text-slate-500">
                  🎯 {VERTICAL_LABELS[topInterest.category] ?? topInterest.category}
                </span>
                <span className="text-[10px] font-bold text-violet-600">{topInterest.score}%</span>
              </div>
              <ScoreBar score={topInterest.score} />
            </div>
          </div>
        )}

        {/* Expand button */}
        {showDetails && (
          <button
            onClick={(e) => { e.stopPropagation(); setExpanded(!expanded); }}
            className="mt-2 w-full flex items-center justify-center gap-1 text-[10px] text-slate-400 hover:text-slate-600 py-1 rounded bg-slate-50/50"
          >
            {expanded ? <ChevronUp size={10} /> : <ChevronDown size={10} />}
            {expanded ? "Masquer les détails" : "Voir tous les intérêts"}
          </button>
        )}

        {/* Détails étendus */}
        {expanded && showDetails && (
          <div className="mt-2 pt-2 border-t border-slate-100 space-y-2 animate-in slide-in-from-top-1 duration-200">
            <div className="grid grid-cols-2 gap-2">
              <div className="bg-slate-50 p-1.5 rounded">
                <p className="text-[9px] text-slate-400 uppercase font-bold">Chômage local</p>
                <p className="text-xs font-bold text-slate-700">{profile.tauxChomageLocal}%</p>
              </div>
              <div className="bg-slate-50 p-1.5 rounded">
                <p className="text-[9px] text-slate-400 uppercase font-bold">Propriétaires</p>
                <p className="text-xs font-bold text-slate-700">{profile.tauxProprietairesLocal}%</p>
              </div>
            </div>

            <div className="space-y-1.5">
              <p className="text-[9px] text-slate-400 uppercase font-bold">Potentiels par secteur</p>
              {Object.entries(profile.potentialByVertical).map(([v, score]: [string, any]) => (
                <div key={v} className="flex items-center gap-2">
                  <span className="text-[10px] w-20 truncate text-slate-600">
                    {VERTICAL_ICONS[v]} {VERTICAL_LABELS[v] ?? v}
                  </span>
                  <div className="flex-1 h-1 bg-slate-100 rounded-full overflow-hidden">
                    <div
                      className={cn("h-full rounded-full", score > 70 ? "bg-green-500" : score > 40 ? "bg-orange-400" : "bg-slate-300")}
                      style={{ width: `${score}%` }}
                    />
                  </div>
                  <span className="text-[9px] font-bold text-slate-500 w-6 text-right">{score}</span>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ── MultiSelectChips ─────────────────────────────────────────────────────────

function MultiSelectChips({ label, options, selected, onChange }: {
  label: string;
  options: Array<{ value: string; label: string }>;
  selected: string[];
  onChange: (vals: string[]) => void;
}) {
  const toggle = (val: string) => {
    if (selected.includes(val)) onChange(selected.filter(s => s !== val));
    else onChange([...selected, val]);
  };

  return (
    <div className="space-y-1.5">
      <Label className="text-xs font-semibold text-slate-600">{label}</Label>
      <div className="flex flex-wrap gap-1">
        {options.map(opt => {
          const isSelected = selected.includes(opt.value);
          return (
            <button
              key={opt.value}
              onClick={() => toggle(opt.value)}
              className={cn(
                "text-[10px] px-2 py-0.5 rounded-full border transition-all",
                isSelected
                  ? "bg-violet-600 border-violet-600 text-white font-bold"
                  : "bg-white border-slate-200 text-slate-600 hover:border-violet-300"
              )}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
    </div>
  );
}

// ── Page Principale ──────────────────────────────────────────────────────────

const QUICK_LOCATIONS = [
  { label: "75000", icon: "🗼" },
  { label: "69000", icon: "🦁" },
  { label: "13000", icon: "⚓" },
  { label: "33000", icon: "🍷" },
  { label: "59000", icon: "🍺" },
];

export default function B2CLeadExtraction() {
  const [location, setLocation] = useState("");
  const [vertical, setVertical] = useState("");
  const [minVerticalScore, setMinVerticalScore] = useState(50);
  const [minQualScore, setMinQualScore] = useState(40);
  const [maxResults, setMaxResults] = useState(50);

  const [ageRanges, setAgeRanges] = useState<string[]>([]);
  const [incomeLevels, setIncomeLevels] = useState<string[]>([]);
  const [csps, setCsps] = useState<string[]>([]);
  const [housingTypes, setHousingTypes] = useState<string[]>([]);
  const [familyStatuses, setFamilyStatuses] = useState<string[]>([]);

  const [results, setResults] = useState<B2CProfile[]>([]);
  const [stats, setStats] = useState<RouterOutputs["aiAutomation"]["b2cLeadExtraction"]["search"]["stats"] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [showDetails, setShowDetails] = useState(true);
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);

  const { data: criteria } = trpc.leadAndScoring.b2cLeadExtraction.getCriteria.useQuery(undefined);

  const searchMutation = trpc.leadAndScoring.b2cLeadExtraction.search.useMutation({
    onSuccess: (data) => {
      setResults(data.results);
      setStats(data.stats);
      setSelected(new Set());
      toast.success(`${data.results.length} profils trouvés`);
    },
    onError: (err) => toast.error(`Erreur: ${getErrorMessage(err)}`),
  });

  const importMutation = trpc.leadAndScoring.b2cLeadExtraction.importToCRM.useMutation({
    onSuccess: (data) => {
      toast.success(`${data.count} profils importés avec succès`);
      setSelected(new Set());
    },
    onError: (err) => toast.error(`Erreur d'import: ${getErrorMessage(err)}`),
  });

  const handleSearch = () => {
    searchMutation.mutate({
      location,
      vertical: vertical === "all" ? undefined : vertical,
      minVerticalScore,
      minQualScore,
      limit: maxResults,
      filters: {
        ageRanges: ageRanges.length ? ageRanges : undefined,
        incomeLevels: incomeLevels.length ? incomeLevels : undefined,
        csps: csps.length ? csps : undefined,
        housingTypes: housingTypes.length ? housingTypes : undefined,
        familyStatuses: familyStatuses.length ? familyStatuses : undefined,
      }
    });
  };

  const handleImport = () => {
    if (selected.size === 0) return;
    importMutation.mutate({
      profileIds: Array.from(selected),
      targetVertical: vertical !== "all" ? vertical : undefined,
    });
  };

  const toggleProfile = (id: string) => {
    const next = new Set(selected);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setSelected(next);
  };

  const toggleAll = () => {
    if (selected.size === results.length) setSelected(new Set());
    else setSelected(new Set(results.map(p => p._profileId)));
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* Header */}
      <header className="bg-white border-b border-slate-200 px-6 py-4 flex items-center justify-between sticky top-0 z-30">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 bg-violet-600 rounded-xl flex items-center justify-center text-white shadow-lg shadow-violet-200">
            <Users size={24} />
          </div>
          <div>
            <h1 className="text-xl font-black text-slate-800 tracking-tight">Moteur B2C iQualif</h1>
            <p className="text-xs text-slate-500 font-medium flex items-center gap-1">
              <Zap size={10} className="text-amber-500" />
              Extraction de profils particuliers qualifiés par IA
            </p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <Badge variant="outline" className="bg-green-50 text-green-700 border-green-200 gap-1 font-bold">
            <div className="w-1.5 h-1.5 rounded-full bg-green-500 animate-pulse" />
            Sources iQualif Live
          </Badge>
          <Button
            variant="ghost" size="sm"
            onClick={() => setIsSidebarOpen(!isSidebarOpen)}
            className="text-slate-500"
          >
            <Filter size={18} />
          </Button>
        </div>
      </header>

      <div className="flex-1 flex overflow-hidden">
        {/* ── Sidebar Filtres ────────────────────────────────────────────── */}
        <div className={cn(
          "bg-white border-r border-slate-200 transition-all duration-300 overflow-y-auto custom-scrollbar",
          isSidebarOpen ? "w-80" : "w-0 opacity-0 invisible"
        )}>
          <Card className="border-0 shadow-none rounded-none">
            {isSidebarOpen && (
              <CardContent className="p-5 space-y-6">
                {/* Localisation */}
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold text-slate-600">
                    <MapPin size={11} className="inline mr-1" />
                    Localisation (Ville, CP, Dpt)
                  </Label>
                  <Input
                    placeholder="Ex: 75000, Lyon, Gironde..."
                    value={location}
                    onChange={e => setLocation(e.target.value)}
                    onKeyDown={e => e.key === "Enter" && handleSearch()}
                    className="h-8 text-sm"
                  />
                  <div className="flex flex-wrap gap-1">
                    {QUICK_LOCATIONS.map(q => (
                      <button key={q.label}
                        onClick={() => setLocation(q.label)}
                        className="text-[10px] px-2 py-0.5 rounded-full border border-slate-200 hover:border-violet-300 hover:bg-violet-50 transition-colors">
                        {q.icon} {q.label}
                      </button>
                    ))}
                  </div>
                </div>

                {/* Secteur cible */}
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold text-slate-600">
                    <Target size={11} className="inline mr-1" />
                    Secteur cible
                  </Label>
                  <Select value={vertical} onValueChange={setVertical}>
                    <SelectTrigger className="h-8 text-xs">
                      <SelectValue placeholder="Tous les secteurs" />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">Tous les secteurs</SelectItem>
                      {criteria?.verticals.map((v) => (
                        <SelectItem key={v.value} value={v.value}>
                          {v.icon} {v.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {vertical && (
                    <div className="space-y-1">
                      <div className="flex items-center justify-between text-[10px] text-slate-500">
                        <span>Score minimum</span>
                        <span className="font-bold">{minVerticalScore}%</span>
                      </div>
                      <Slider
                        value={[minVerticalScore]}
                        onValueChange={([v]) => setMinVerticalScore(v)}
                        min={0} max={100} step={5}
                        className="w-full"
                      />
                    </div>
                  )}
                </div>

                {/* Âges */}
                {criteria && (
                  <MultiSelectChips
                    label="🎂 Tranches d'âge"
                    options={criteria.ageRanges}
                    selected={ageRanges}
                    onChange={setAgeRanges}
                  />
                )}

                {/* Revenus */}
                {criteria && (
                  <MultiSelectChips
                    label="💰 Niveau de revenus"
                    options={criteria.incomeLevels}
                    selected={incomeLevels}
                    onChange={setIncomeLevels}
                  />
                )}

                {/* CSP */}
                {criteria && (
                  <MultiSelectChips
                    label="💼 CSP"
                    options={criteria.csps}
                    selected={csps}
                    onChange={setCsps}
                  />
                )}

                {/* Logement */}
                {criteria && (
                  <MultiSelectChips
                    label="🏠 Type de logement"
                    options={criteria.housingTypes}
                    selected={housingTypes}
                    onChange={setHousingTypes}
                  />
                )}

                {/* Statut familial */}
                {criteria && (
                  <MultiSelectChips
                    label="👨‍👩‍👧 Situation familiale"
                    options={criteria.familyStatuses}
                    selected={familyStatuses}
                    onChange={setFamilyStatuses}
                  />
                )}

                {/* Score minimum */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <Label className="text-xs font-semibold text-slate-600">
                      <Star size={11} className="inline mr-1" />
                      Score qualification min.
                    </Label>
                    <span className="text-xs font-bold text-violet-600">{minQualScore}/100</span>
                  </div>
                  <Slider
                    value={[minQualScore]}
                    onValueChange={([v]) => setMinQualScore(v)}
                    min={0} max={90} step={5}
                    className="w-full"
                  />
                  <div className="flex justify-between text-[9px] text-slate-400">
                    <span>Tous</span><span>Chauds uniquement</span>
                  </div>
                </div>

                {/* Nombre max résultats */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between">
                    <Label className="text-xs font-semibold text-slate-600">
                      Profils max
                    </Label>
                    <span className="text-xs font-bold">{maxResults}</span>
                  </div>
                  <Slider
                    value={[maxResults]}
                    onValueChange={([v]) => setMaxResults(v)}
                    min={10} max={200} step={10}
                  />
                </div>

                {/* Options */}
                <div className="flex items-center justify-between">
                  <Label className="text-xs text-slate-600">Afficher les détails</Label>
                  <Switch checked={showDetails} onCheckedChange={setShowDetails} />
                </div>

                {/* Bouton recherche */}
                <Button
                  className="w-full bg-violet-600 hover:bg-violet-700 gap-2"
                  onClick={handleSearch}
                  disabled={searchMutation.isPending}
                >
                  {searchMutation.isPending
                    ? <><Loader2 size={14} className="animate-spin" />Analyse en cours…</>
                    : <><Users size={14} />Trouver des profils B2C</>}
                </Button>

                {/* Reset */}
                {(ageRanges.length || incomeLevels.length || csps.length || housingTypes.length || familyStatuses.length || vertical) && (
                  <button
                    onClick={() => { setAgeRanges([]); setIncomeLevels([]); setCsps([]); setHousingTypes([]); setFamilyStatuses([]); setVertical(""); }}
                    className="w-full text-xs text-slate-400 hover:text-slate-600 underline"
                  >
                    Réinitialiser les filtres
                  </button>
                )}
              </CardContent>
            )}
          </Card>
        </div>

        {/* ── Résultats ──────────────────────────────────────────────────── */}
        <div className="flex-1 p-6 overflow-y-auto custom-scrollbar space-y-3">
          {/* Stats panel */}
          {stats && results.length > 0 && (
            <Card className="border-violet-100 bg-gradient-to-r from-violet-50/50 to-transparent">
              <CardContent className="pt-3 pb-3">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div className="text-center">
                    <p className="text-2xl font-black text-violet-600">{results.length}</p>
                    <p className="text-[10px] text-slate-500">Profils trouvés</p>
                  </div>
                  <div className="text-center">
                    <p className="text-2xl font-black text-green-600">{stats.avgQualificationScore}</p>
                    <p className="text-[10px] text-slate-500">Score moyen</p>
                  </div>
                  <div className="text-center">
                    <p className="text-2xl font-black text-orange-500">
                      {results.filter(p => p.qualificationLabel === "chaud").length}
                    </p>
                    <p className="text-[10px] text-slate-500">Profils chauds 🔥</p>
                  </div>
                  <div className="text-center">
                    <p className="text-2xl font-black text-blue-500">
                      {stats.topInterests[0]
                        ? `${stats.topInterests[0].avgScore}%`
                        : "—"}
                    </p>
                    <p className="text-[10px] text-slate-500">
                      {stats.topInterests[0]
                        ? `Top: ${VERTICAL_LABELS[stats.topInterests[0].interest] ?? stats.topInterests[0].interest}`
                        : "Top intérêt"}
                    </p>
                  </div>
                </div>
              </CardContent>
            </Card>
          )}

          {/* Barre d'actions */}
          {results.length > 0 && (
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <span className="text-sm font-semibold text-slate-700">
                  {results.length} profil(s)
                </span>
                {vertical && (
                  <Badge variant="outline" className="text-xs">
                    {VERTICAL_ICONS[vertical]} {VERTICAL_LABELS[vertical]}
                  </Badge>
                )}
                <button
                  onClick={toggleAll}
                  className="text-xs text-slate-400 hover:text-violet-600 underline underline-offset-2"
                >
                  {selected.size === results.length ? "Tout désélectionner" : "Tout sélectionner"}
                </button>
              </div>

              {selected.size > 0 && (
                <Button
                  size="sm"
                  className="gap-1.5 bg-green-600 hover:bg-green-700 h-8"
                  onClick={handleImport}
                  disabled={importMutation.isPending}
                >
                  {importMutation.isPending
                    ? <Loader2 size={12} className="animate-spin" />
                    : <Download size={12} />}
                  Importer {selected.size} profil(s) dans le CRM
                </Button>
              )}
            </div>
          )}

          {/* Grille de profils */}
          {results.length > 0 ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
              {results.map(profile => (
                <B2CProfileCard
                  key={profile._profileId}
                  profile={profile}
                  selected={selected.has(profile._profileId)}
                  onToggle={() => toggleProfile(profile._profileId)}
                  showDetails={showDetails}
                />
              ))}
            </div>
          ) : searchMutation.isSuccess && !searchMutation.isPending ? (
            <div className="flex flex-col items-center justify-center py-20 text-slate-400 bg-slate-50 rounded-xl border-2 border-dashed border-slate-200">
              <Users size={40} className="mb-3 opacity-20" />
              <p className="text-sm font-semibold text-slate-600">Aucun profil</p>
              <p className="text-xs mt-1 text-center max-w-xs">
                Essayez d'élargir les critères : supprimez des filtres ou abaissez le score minimum
              </p>
            </div>
          ) : !searchMutation.isPending ? (
            <div className="flex flex-col items-center justify-center py-24 text-slate-300 bg-slate-50/50 rounded-xl border-2 border-dashed border-slate-100">
              <Target size={48} className="mb-4 opacity-30" />
              <p className="text-base font-semibold text-slate-400">Définissez vos critères</p>
              <p className="text-sm mt-1 text-center max-w-xs text-slate-400">
                Utilisez les filtres à gauche pour extraire des profils B2C ultra-qualifiés.
              </p>
            </div>
          ) : (
             <div className="flex flex-col items-center justify-center py-24">
                <Loader2 size={40} className="animate-spin text-violet-500 mb-4" />
                <p className="text-slate-500 font-medium">Moteur iQualif en cours d'analyse...</p>
             </div>
          )}
        </div>
      </div>
    </div>
  );
}
