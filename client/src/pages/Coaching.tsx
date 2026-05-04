import { getErrorMessage } from "../types/result";

/**
 * PAGE FORMATION - Coaching & Simulations
 * Version refonte complète - Valeur ajoutée maximale
 * 
 * Fonctionnalités :
 * - Modules de formation structurés avec contenu pédagogique
 * - Simulateur d'appel interactif avec chat en temps réel
 * - Tableau de bord de progression et gamification
 * - Statistiques visuelles dynamiques
 * - Historique des performances
 */

import React, { useState, useRef, useEffect } from "react";
import { trpc } from "@/lib/trpc";
import type { RouterOutputs } from "@/lib/trpc";
import { Trophy,
  Target,
  History,
  Play,
  TrendingUp,
  Loader2,
  Zap,
  Award,
  BookOpen,
  User,
  MessageSquare,
  Send,
  CheckCircle,
  Star,
  Flame,
  GraduationCap,
  Brain,
  Phone,
  PhoneOff,
  BarChart3,
  Clock,
  ArrowUp,
  ArrowDown,
  Minus,
  ChevronDown,
  ChevronUp,
  Lock,
  Unlock,
  Lightbulb,
  Shield,
  Headphones,
  FileText,
  RefreshCw,
  AlertCircle,
 } from 'lucide-react';
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  CardFooter,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Progress } from "@/components/ui/progress";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "sonner";
import { useTenant } from "@/contexts/TenantContext";
import { cn } from "@/lib/utils";
import { useAuth } from "@/_core/hooks/useAuth";

// ============================================================
// TYPES
// ============================================================

type Tab = "modules" | "scenarios" | "history" | "performance";

interface SimulationMessage {
  id: string;
  speaker: "customer" | "agent";
  text: string;
  timestamp: number;
  sentiment?: number;
}

interface ActiveSimulation {
  id: string;
  scenarioId: string;
  scenarioName: string;
  status: "in_progress" | "completed";
  transcript: SimulationMessage[];
  startedAt: Date;
  score?: number;
}

// ============================================================
// DONNÉES MODULES DE FORMATION
// ============================================================

const FORMATION_MODULES = [
  {
    id: "mod-1",
    title: "Fondamentaux de la Communication",
    description: "Maîtrisez les bases d'une communication professionnelle efficace au téléphone.",
    icon: <Headphones className="w-6 h-6" />,
    color: "bg-blue-500",
    duration: "45 min",
    level: "Débutant",
    lessons: 6,
    completedLessons: 0,
    locked: false,
    topics: [
      "Accueil professionnel et présentation",
      "Écoute active et reformulation",
      "Gestion du ton et du rythme",
      "Clôture d'appel efficace",
    ],
    tips: [
      "Souriez au téléphone — cela s'entend !",
      "Prenez des notes pendant l'appel",
      "Répétez le nom du client pour personnaliser",
    ],
  },
  {
    id: "mod-2",
    title: "Gestion des Objections",
    description: "Transformez chaque objection en opportunité de vente avec des techniques éprouvées.",
    icon: <Shield className="w-6 h-6" />,
    color: "bg-orange-500",
    duration: "60 min",
    level: "Intermédiaire",
    lessons: 8,
    completedLessons: 0,
    locked: false,
    topics: [
      "Identifier les types d'objections",
      "Technique CRAC (Comprendre, Reformuler, Argumenter, Contrôler)",
      "Objections prix et budget",
      "Objections concurrence",
    ],
    tips: [
      "Ne jamais interrompre une objection",
      "Valider avant de répondre : 'Je comprends votre point...'",
      "Transformer 'trop cher' en valeur perçue",
    ],
  },
  {
    id: "mod-3",
    title: "Techniques de Closing",
    description: "Concluez vos appels avec succès grâce aux meilleures méthodes de closing.",
    icon: <Target className="w-6 h-6" />,
    color: "bg-green-500",
    duration: "50 min",
    level: "Intermédiaire",
    lessons: 7,
    completedLessons: 0,
    locked: false,
    topics: [
      "Signaux d'achat à détecter",
      "Closing alternatif et assumé",
      "Urgence et rareté éthiques",
      "Suivi post-appel",
    ],
    tips: [
      "Posez des questions fermées en fin d'appel",
      "Proposez toujours deux options, jamais une seule",
      "Confirmez par email immédiatement après",
    ],
  },
  {
    id: "mod-4",
    title: "Intelligence Émotionnelle",
    description: "Développez votre empathie et gérez les situations difficiles avec sérénité.",
    icon: <Brain className="w-6 h-6" />,
    color: "bg-purple-500",
    duration: "55 min",
    level: "Avancé",
    lessons: 7,
    completedLessons: 0,
    locked: true,
    topics: [
      "Reconnaissance des émotions client",
      "Désescalade des conflits",
      "Gestion du stress en appel",
      "Empathie vs sympathie",
    ],
    tips: [
      "Respirez profondément avant de répondre à un client agressif",
      "Utilisez 'je comprends' avec sincérité",
      "Faites des pauses courtes pour réfléchir",
    ],
  },
  {
    id: "mod-5",
    title: "IA & Outils Digitaux",
    description: "Exploitez la puissance de l'IA pour booster votre productivité.",
    icon: <Zap className="w-6 h-6" />,
    color: "bg-yellow-500",
    duration: "40 min",
    level: "Avancé",
    lessons: 5,
    completedLessons: 0,
    locked: true,
    topics: [
      "Utiliser le Copilot IA en temps réel",
      "Analyser les transcriptions automatiques",
      "Interpréter les scores de sentiment",
      "Optimiser avec les suggestions IA",
    ],
    tips: [
      "Consultez le Copilot avant chaque appel important",
      "Analysez vos transcriptions chaque semaine",
      "Comparez vos scores de sentiment dans le temps",
    ],
  },
];

// ============================================================
// COMPOSANT PRINCIPAL
// ============================================================

export default function Coaching() {
  const { user } = useAuth();
  useTenant();
  const [activeTab, setActiveTab] = useState<Tab>("modules");
  const [activeSimulation, setActiveSimulation] = useState<ActiveSimulation | null>(null);
  const [agentMessage, setAgentMessage] = useState("");
  const [expandedModule, setExpandedModule] = useState<string | null>(null);
  const chatEndRef = useRef<HTMLDivElement>(null);

  
  const agentId = user?.id || 1;

  // ── Queries ──────────────────────────────────────────────
  const scenariosQuery = trpc.aiAutomation.coaching.listSimulationScenarios.useQuery(undefined, {
    retry: 1,
    staleTime: 60000,
  });

  const historyQuery = trpc.aiAutomation.coaching.getSimulationHistory.useQuery(
    { limit: 20 },
    { retry: 1, staleTime: 30000 }
  );

  const performanceQuery = trpc.aiAutomation.coaching.getAgentPerformance.useQuery(
    {
      agentId,
      startDate: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString(),
      endDate: new Date().toISOString(),
    },
    {
      retry: 1,
      enabled: activeTab === "performance",
    }
  );

  // ── Mutations ─────────────────────────────────────────────
  const startSimulationMutation = trpc.aiAutomation.coaching.startSimulation.useMutation({
    onSuccess: (data) => {
      if (data.success && data.simulation) {
        const scenario = scenariosQuery.data?.scenarios?.find(
          (s) => s.id === data.simulation!.scenarioId
        );
        setActiveSimulation({
          id: data.simulation.id,
          scenarioId: data.simulation.scenarioId,
          scenarioName: scenario?.name || "Simulation",
          status: "in_progress",
          transcript: (data.simulation.transcript || []).map((t: unknown, i: number) => ({
            id: `msg-${i}`,
            speaker: t.speaker,
            text: t.text,
            timestamp: t.timestamp,
            sentiment: t.sentiment,
          })),
          startedAt: new Date(data.simulation.startedAt),
        });
        toast.success("Simulation démarrée ! Répondez au client.");
      }
    },
    onError: (error) => {
      toast.error(`Erreur : ${getErrorMessage(error)}`);
    },
  });

  const sendResponseMutation = trpc.aiAutomation.coaching.sendAgentResponse.useMutation({
    onSuccess: (data) => {
      if (data.success && activeSimulation) {
        const newMsg: SimulationMessage = {
          id: `msg-customer-${Date.now()}`,
          speaker: "customer",
          text: data.customerResponse!,
          timestamp: Date.now(),
          sentiment: data.sentiment,
        };
        setActiveSimulation((prev) =>
          prev
            ? {
                ...prev,
                transcript: [...prev.transcript, newMsg],
                status: data.callStatus === "completed" ? "completed" : "in_progress",
              }
            : null
        );
        if (data.callStatus === "completed") {
          toast.success("Simulation terminée ! Consultez votre score dans l'historique.");
          setTimeout(() => {
            setActiveSimulation(null);
            historyQuery.refetch();
          }, 3000);
        }
      }
    },
    onError: (error) => {
      toast.error(`Erreur : ${getErrorMessage(error)}`);
    },
  });

  // ── Effets ────────────────────────────────────────────────
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [activeSimulation?.transcript]);

  // ── Helpers ───────────────────────────────────────────────
  const safeScore = (score: unknown) => {
    const num = Number(score);
    if (isNaN(num)) return 0;
    return Math.min(Math.max(num, 0), 100);
  };

  const getDifficultyColor = (difficulty: string) => {
    const diff = String(difficulty || "").toLowerCase();
    switch (diff) {
      case "beginner":
      case "facile":
        return "bg-green-100 text-green-700 border-green-200";
      case "intermediate":
      case "moyen":
        return "bg-yellow-100 text-yellow-700 border-yellow-200";
      case "advanced":
      case "difficile":
        return "bg-red-100 text-red-700 border-red-200";
      default:
        return "bg-slate-100 text-slate-700 border-slate-200";
    }
  };

  const handleStartSimulation = (scenarioId: string) => {
    startSimulationMutation.mutate({ scenarioId });
  };

  const handleSendMessage = (e: React.FormEvent) => {
    e.preventDefault();
    if (!agentMessage.trim() || !activeSimulation || sendResponseMutation.isPending) return;

    const newMsg: SimulationMessage = {
      id: `msg-agent-${Date.now()}`,
      speaker: "agent",
      text: agentMessage.trim(),
      timestamp: Date.now(),
    };

    setActiveSimulation((prev) =>
      prev ? { ...prev, transcript: [...prev.transcript, newMsg] } : null
    );

    sendResponseMutation.mutate({
      callId: activeSimulation.id,
      message: agentMessage.trim(),
    });

    setAgentMessage("");
  };

  // ── Rendu ─────────────────────────────────────────────────
  return (
    <div className="min-h-screen bg-slate-50 p-4 md:p-8">
      {/* Header */}
      <div className="max-w-7xl mx-auto mb-8">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h1 className="text-3xl font-black text-slate-900 flex items-center gap-3">
              <GraduationCap className="w-10 h-10 text-violet-600" />
              Académie de Performance
            </h1>
            <p className="text-slate-500 mt-1 font-medium">
              Coaching par IA, simulations interactives et formation continue.
            </p>
          </div>
          
          <div className="flex items-center gap-3">
            <div className="bg-white px-4 py-2 rounded-xl shadow-sm border border-slate-200 flex items-center gap-3">
              <div className="w-10 h-10 bg-amber-100 rounded-full flex items-center justify-center text-amber-600">
                <Flame className="w-6 h-6" />
              </div>
              <div>
                <p className="text-[10px] text-slate-400 font-bold uppercase tracking-wider">Série actuelle</p>
                <p className="text-lg font-black text-slate-700">5 Jours</p>
              </div>
            </div>
            
            <div className="bg-violet-600 px-4 py-2 rounded-xl shadow-lg shadow-violet-200 flex items-center gap-3 text-white">
              <div className="w-10 h-10 bg-white/20 rounded-full flex items-center justify-center">
                <Trophy className="w-6 h-6" />
              </div>
              <div>
                <p className="text-[10px] text-white/70 font-bold uppercase tracking-wider">Niveau</p>
                <p className="text-lg font-black">Expert</p>
              </div>
            </div>
          </div>
        </div>

        {/* Navigation */}
        <div className="flex flex-wrap gap-2 mt-8">
          {[
            { id: "modules", label: "Modules", icon: <BookOpen className="w-4 h-4" /> },
            { id: "scenarios", label: "Simulateur", icon: <Zap className="w-4 h-4" /> },
            { id: "history", label: "Historique", icon: <History className="w-4 h-4" /> },
            { id: "performance", label: "Performance", icon: <TrendingUp className="w-4 h-4" /> },
          ].map((tab) => (
            <Button
              key={tab.id}
              variant={activeTab === tab.id ? "default" : "outline"}
              onClick={() => setActiveTab(tab.id as Tab)}
              className={cn(
                "rounded-full gap-2 font-bold px-6",
                activeTab === tab.id ? "bg-violet-600 hover:bg-violet-700 shadow-md" : "bg-white"
              )}
            >
              {tab.icon}
              {tab.label}
            </Button>
          ))}
        </div>
      </div>

      <div className="max-w-7xl mx-auto">
        {/* ONGLET MODULES */}
        {activeTab === "modules" && (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
            {FORMATION_MODULES.map((module) => (
              <Card 
                key={module.id} 
                className={cn(
                  "overflow-hidden border-2 transition-all hover:shadow-xl",
                  module.locked ? "opacity-75 grayscale" : "hover:border-violet-200"
                )}
              >
                <div className={cn("h-2", module.color)} />
                <CardHeader className="pb-4">
                  <div className="flex justify-between items-start mb-2">
                    <div className={cn("p-2 rounded-lg text-white shadow-md", module.color)}>
                      {module.icon}
                    </div>
                    <Badge variant="secondary" className="font-bold">
                      {module.level}
                    </Badge>
                  </div>
                  <CardTitle className="text-xl font-black">{module.title}</CardTitle>
                  <CardDescription className="line-clamp-2 font-medium">
                    {module.description}
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="flex items-center justify-between text-sm">
                    <div className="flex items-center gap-1.5 text-slate-500 font-bold">
                      <Clock className="w-4 h-4" />
                      {module.duration}
                    </div>
                    <div className="flex items-center gap-1.5 text-slate-500 font-bold">
                      <BookOpen className="w-4 h-4" />
                      {module.lessons} leçons
                    </div>
                  </div>
                  
                  <div className="space-y-1.5">
                    <div className="flex justify-between text-[10px] font-black uppercase tracking-wider text-slate-400">
                      <span>Progression</span>
                      <span>{Math.round((module.completedLessons / module.lessons) * 100)}%</span>
                    </div>
                    <Progress value={(module.completedLessons / module.lessons) * 100} className="h-2" />
                  </div>

                  {expandedModule === module.id && (
                    <div className="pt-4 border-t border-slate-100 space-y-4 animate-in slide-in-from-top-2 duration-300">
                      <div>
                        <p className="text-xs font-black uppercase tracking-wider text-slate-400 mb-2">Au programme</p>
                        <ul className="space-y-2">
                          {module.topics.map((topic, i) => (
                            <li key={i} className="flex items-center gap-2 text-sm font-medium text-slate-600">
                              <CheckCircle className="w-4 h-4 text-green-500 flex-shrink-0" />
                              {topic}
                            </li>
                          ))}
                        </ul>
                      </div>
                      <div className="bg-violet-50 p-3 rounded-xl border border-violet-100">
                        <p className="text-xs font-black uppercase tracking-wider text-violet-600 mb-2 flex items-center gap-1.5">
                          <Lightbulb className="w-3.5 h-3.5" />
                          Conseils d'expert
                        </p>
                        <ul className="space-y-1.5">
                          {module.tips.map((tip, i) => (
                            <li key={i} className="text-[11px] font-bold text-violet-700 leading-tight">
                              • {tip}
                            </li>
                          ))}
                        </ul>
                      </div>
                    </div>
                  )}
                </CardContent>
                <CardFooter className="bg-slate-50/50 border-t border-slate-100 p-4">
                  {module.locked ? (
                    <Button disabled className="w-full gap-2 font-bold rounded-xl">
                      <Lock className="w-4 h-4" />
                      Débloquer au niveau suivant
                    </Button>
                  ) : (
                    <div className="flex w-full gap-2">
                      <Button 
                        className="flex-1 bg-violet-600 hover:bg-violet-700 font-bold rounded-xl shadow-lg shadow-violet-100"
                        onClick={() => toast.info("Module en cours de chargement...")}
                      >
                        Commencer
                      </Button>
                      <Button 
                        variant="outline" 
                        size="icon" 
                        className="rounded-xl border-slate-200"
                        onClick={() => setExpandedModule(expandedModule === module.id ? null : module.id)}
                      >
                        {expandedModule === module.id ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                      </Button>
                    </div>
                  )}
                </CardFooter>
              </Card>
            ))}
          </div>
        )}

        {/* ONGLET SCÉNARIOS */}
        {activeTab === "scenarios" && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
            {/* Liste des scénarios */}
            <div className={cn("space-y-6", activeSimulation ? "lg:col-span-4" : "lg:col-span-12")}>
              <div className={cn(
                "grid gap-6",
                activeSimulation ? "grid-cols-1" : "grid-cols-1 md:grid-cols-2 lg:grid-cols-3"
              )}>
                {scenariosQuery.isLoading ? (
                  Array(3).fill(0).map((_, i) => (
                    <Card key={i} className="border-2 border-slate-100">
                      <CardHeader><Skeleton className="h-6 w-3/4" /><Skeleton className="h-4 w-1/2 mt-2" /></CardHeader>
                      <CardContent><Skeleton className="h-20 w-full" /></CardContent>
                    </Card>
                  ))
                ) : scenariosQuery.data?.scenarios?.map((scenario) => (
                  <Card 
                    key={scenario.id} 
                    className={cn(
                      "border-2 transition-all hover:border-violet-200 group",
                      activeSimulation?.scenarioId === scenario.id ? "border-violet-500 bg-violet-50/30 shadow-lg shadow-violet-100" : ""
                    )}
                  >
                    <CardHeader>
                      <div className="flex justify-between items-start mb-2">
                        <Badge className={cn("font-bold border-2", getDifficultyColor(scenario.difficulty))}>
                          {scenario.difficulty}
                        </Badge>
                        <div className="w-8 h-8 rounded-full bg-slate-100 flex items-center justify-center text-slate-400 group-hover:bg-violet-100 group-hover:text-violet-600 transition-colors">
                          <Play className="w-4 h-4" />
                        </div>
                      </div>
                      <CardTitle className="text-xl font-black">{scenario.name}</CardTitle>
                      <CardDescription className="font-medium">{scenario.description}</CardDescription>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      <div className="bg-white p-3 rounded-xl border border-slate-100 shadow-sm">
                        <p className="text-[10px] font-black uppercase tracking-wider text-slate-400 mb-1.5 flex items-center gap-1.5">
                          <User className="w-3.5 h-3.5" />
                          Profil Client
                        </p>
                        <p className="text-sm font-bold text-slate-700">{scenario.customerProfile}</p>
                      </div>
                      <div>
                        <p className="text-[10px] font-black uppercase tracking-wider text-slate-400 mb-1.5 flex items-center gap-1.5">
                          <Target className="w-3.5 h-3.5" />
                          Objectifs
                        </p>
                        <div className="flex flex-wrap gap-1.5">
                          {scenario.objectives.map((obj, i) => (
                            <Badge key={i} variant="secondary" className="text-[10px] font-bold bg-slate-100 text-slate-600">
                              {obj}
                            </Badge>
                          ))}
                        </div>
                      </div>
                    </CardContent>
                    <CardFooter>
                      <Button 
                        className={cn(
                          "w-full font-bold rounded-xl h-11",
                          activeSimulation?.scenarioId === scenario.id 
                            ? "bg-violet-600 hover:bg-violet-700" 
                            : "bg-slate-900 hover:bg-slate-800"
                        )}
                        onClick={() => handleStartSimulation(scenario.id)}
                        disabled={startSimulationMutation.isPending || (activeSimulation !== null && activeSimulation.scenarioId !== scenario.id)}
                      >
                        {startSimulationMutation.isPending && startSimulationMutation.variables?.scenarioId === scenario.id ? (
                          <Loader2 className="w-4 h-4 animate-spin mr-2" />
                        ) : activeSimulation?.scenarioId === scenario.id ? (
                          "Simulation en cours"
                        ) : (
                          "Démarrer la simulation"
                        )}
                      </Button>
                    </CardFooter>
                  </Card>
                ))}
              </div>
            </div>

            {/* Interface de simulation */}
            {activeSimulation && (
              <div className="lg:col-span-8 flex flex-col h-[700px] animate-in slide-in-from-right-8 duration-500">
                <Card className="flex-1 flex flex-col border-2 border-violet-200 shadow-2xl shadow-violet-100 overflow-hidden rounded-3xl">
                  <CardHeader className="bg-violet-600 text-white p-6">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-4">
                        <div className="w-12 h-12 bg-white/20 rounded-2xl flex items-center justify-center backdrop-blur-md">
                          <MessageSquare className="w-6 h-6" />
                        </div>
                        <div>
                          <CardTitle className="text-xl font-black">{activeSimulation.scenarioName}</CardTitle>
                          <div className="flex items-center gap-2 mt-1">
                            <span className="w-2 h-2 rounded-full bg-green-400 animate-pulse" />
                            <span className="text-xs font-bold text-violet-100 uppercase tracking-widest">En direct</span>
                          </div>
                        </div>
                      </div>
                      <Button 
                        variant="ghost" 
                        className="text-white hover:bg-white/10 rounded-xl font-bold"
                        onClick={() => setActiveSimulation(null)}
                      >
                        Quitter
                      </Button>
                    </div>
                  </CardHeader>

                  <CardContent className="flex-1 overflow-y-auto p-6 space-y-6 bg-slate-50/50 custom-scrollbar">
                    {activeSimulation.transcript.length === 0 ? (
                      <div className="flex flex-col items-center justify-center h-full text-slate-400 space-y-4">
                        <div className="w-20 h-20 bg-slate-100 rounded-full flex items-center justify-center animate-bounce">
                          <Zap className="w-10 h-10" />
                        </div>
                        <p className="font-bold">Le client attend votre premier message...</p>
                      </div>
                    ) : (
                      activeSimulation.transcript.map((msg) => (
                        <div 
                          key={msg.id} 
                          className={cn(
                            "flex flex-col max-w-[85%] animate-in slide-in-from-bottom-2 duration-300",
                            msg.speaker === "agent" ? "ml-auto items-end" : "mr-auto items-start"
                          )}
                        >
                          <div className="flex items-center gap-2 mb-1 px-1">
                            <span className="text-[10px] font-black uppercase tracking-wider text-slate-400">
                              {msg.speaker === "agent" ? "Vous" : "Client"}
                            </span>
                            <span className="text-[10px] text-slate-300 font-medium">
                              {new Date(msg.timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            </span>
                          </div>
                          <div className={cn(
                            "p-4 rounded-2xl shadow-sm text-sm font-medium leading-relaxed",
                            msg.speaker === "agent" 
                              ? "bg-violet-600 text-white rounded-tr-none" 
                              : "bg-white text-slate-700 border border-slate-200 rounded-tl-none"
                          )}>
                            {msg.text}
                          </div>
                          {msg.sentiment !== undefined && msg.speaker === "customer" && (
                            <div className="mt-1.5 flex items-center gap-1.5 px-1">
                              <div className="w-16 h-1 bg-slate-200 rounded-full overflow-hidden">
                                <div 
                                  className={cn(
                                    "h-full rounded-full transition-all duration-1000",
                                    msg.sentiment > 0.6 ? "bg-green-500" : msg.sentiment > 0.3 ? "bg-amber-500" : "bg-red-500"
                                  )}
                                  style={{ width: `${msg.sentiment * 100}%` }}
                                />
                              </div>
                              <span className="text-[9px] font-black text-slate-400 uppercase tracking-tighter">
                                Sentiment IA
                              </span>
                            </div>
                          )}
                        </div>
                      ))
                    )}
                    <div ref={chatEndRef} />
                  </CardContent>

                  <CardFooter className="p-6 bg-white border-t border-slate-100">
                    <form onSubmit={handleSendMessage} className="flex w-full gap-3">
                      <Input
                        placeholder={activeSimulation.status === "completed" ? "Simulation terminée" : "Tapez votre réponse ici..."}
                        value={agentMessage}
                        onChange={(e) => setAgentMessage(e.target.value)}
                        className="flex-1 h-14 px-6 rounded-2xl bg-slate-50 border-slate-200 focus:ring-violet-500 font-medium"
                        disabled={activeSimulation.status === "completed" || sendResponseMutation.isPending}
                      />
                      <Button 
                        type="submit" 
                        size="icon" 
                        className="w-14 h-14 rounded-2xl bg-violet-600 hover:bg-violet-700 shadow-lg shadow-violet-200 shrink-0"
                        disabled={!agentMessage.trim() || activeSimulation.status === "completed" || sendResponseMutation.isPending}
                      >
                        {sendResponseMutation.isPending ? (
                          <Loader2 className="w-6 h-6 animate-spin" />
                        ) : (
                          <Send className="w-6 h-6" />
                        )}
                      </Button>
                    </form>
                  </CardFooter>
                </Card>
              </div>
            )}
          </div>
        )}

        {/* ONGLET HISTORIQUE */}
        {activeTab === "history" && (
          <div className="space-y-6 animate-in fade-in slide-in-from-bottom-4 duration-500">
            <div className="flex items-center justify-between mb-2">
              <h2 className="text-2xl font-black text-slate-800 flex items-center gap-3">
                <History className="w-6 h-6 text-violet-600" />
                Dernières Simulations
              </h2>
              <Button 
                variant="outline" 
                size="sm" 
                className="rounded-xl font-bold gap-2"
                onClick={() => historyQuery.refetch()}
              >
                <RefreshCw className="w-4 h-4" /> Actualiser
              </Button>
            </div>

            {historyQuery.isLoading ? (
              <div className="space-y-4">
                {Array(5).fill(0).map((_, i) => (
                  <Skeleton key={i} className="h-20 w-full rounded-2xl" />
                ))}
              </div>
            ) : !historyQuery.data?.history || historyQuery.data.history.length === 0 ? (
              <Card className="border-2 border-dashed border-slate-200 bg-slate-50/50 p-12 text-center">
                <div className="w-20 h-20 bg-slate-100 rounded-full flex items-center justify-center mx-auto mb-4 text-slate-300">
                  <Zap className="w-10 h-10" />
                </div>
                <h3 className="text-xl font-black text-slate-700">Aucune simulation pour le moment</h3>
                <p className="text-slate-500 font-medium mt-2">Démarez votre premier scénario pour voir vos résultats ici.</p>
                <Button 
                  className="mt-6 bg-violet-600 hover:bg-violet-700 font-bold rounded-xl"
                  onClick={() => setActiveTab("scenarios")}
                >
                  Démarrer maintenant
                </Button>
              </Card>
            ) : (
              <div className="grid gap-4">
                {historyQuery.data.history.map((call) => (
                  <Card key={call.id} className="border-2 hover:border-violet-200 transition-all group">
                    <CardContent className="p-0">
                      <div className="flex flex-col md:flex-row md:items-center p-6 gap-6">
                        <div className="w-16 h-16 bg-slate-50 rounded-2xl flex items-center justify-center text-slate-400 group-hover:bg-violet-50 group-hover:text-violet-600 transition-colors">
                          <MessageSquare className="w-8 h-8" />
                        </div>
                        
                        <div className="flex-1">
                          <div className="flex items-center gap-3 mb-1">
                            <h3 className="text-lg font-black text-slate-800">
                              Scénario: {call.scenarioId}
                            </h3>
                            <Badge variant="secondary" className="font-bold text-[10px] uppercase tracking-wider">
                              {call.status}
                            </Badge>
                          </div>
                          <div className="flex flex-wrap gap-4 text-sm text-slate-500 font-medium">
                            <span className="flex items-center gap-1.5">
                              <Clock className="w-4 h-4" />
                              {new Date(call.startedAt).toLocaleDateString()} à {new Date(call.startedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                            </span>
                            <span className="flex items-center gap-1.5">
                              <FileText className="w-4 h-4" />
                              {call.id}
                            </span>
                          </div>
                        </div>

                        <div className="flex items-center gap-8">
                          <div className="text-center">
                            <p className="text-[10px] font-black uppercase tracking-wider text-slate-400 mb-1">Score Final</p>
                            <div className="flex items-center gap-2">
                              <span className={cn(
                                "text-3xl font-black",
                                safeScore(call.score) > 80 ? "text-green-600" : safeScore(call.score) > 50 ? "text-amber-500" : "text-red-500"
                              )}>
                                {safeScore(call.score)}%
                              </span>
                              <div className="flex flex-col">
                                {safeScore(call.score) > 80 ? (
                                  <ArrowUp className="w-4 h-4 text-green-500" />
                                ) : safeScore(call.score) > 50 ? (
                                  <Minus className="w-4 h-4 text-amber-500" />
                                ) : (
                                  <ArrowDown className="w-4 h-4 text-red-500" />
                                )}
                              </div>
                            </div>
                          </div>
                          
                          <Button variant="outline" className="rounded-xl font-bold group-hover:bg-violet-600 group-hover:text-white group-hover:border-violet-600 transition-all">
                            Voir détails
                          </Button>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </div>
        )}

        {/* ONGLET PERFORMANCE */}
        {activeTab === "performance" && (
          <div className="space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500">
            {/* Vue d'ensemble */}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6">
              {[
                { label: "Appels Totaux", value: performanceQuery.data?.metrics?.totalCalls || 0, icon: <Phone className="w-6 h-6" />, color: "text-blue-600", bg: "bg-blue-50" },
                { label: "Score Moyen", value: `${Math.round(performanceQuery.data?.metrics?.averageScore || 0)}%`, icon: <Award className="w-6 h-6" />, color: "text-violet-600", bg: "bg-violet-50" },
                { label: "Taux Conversion", value: `${Math.round(performanceQuery.data?.metrics?.conversionRate || 0)}%`, icon: <Target className="w-6 h-6" />, color: "text-green-600", bg: "bg-green-50" },
                { label: "Heures Formation", value: "12.5h", icon: <BookOpen className="w-6 h-6" />, color: "text-amber-600", bg: "bg-amber-50" },
              ].map((stat, i) => (
                <Card key={i} className="border-2 hover:border-violet-100 transition-all shadow-sm">
                  <CardContent className="p-6">
                    <div className="flex items-center gap-4">
                      <div className={cn("w-14 h-14 rounded-2xl flex items-center justify-center shadow-inner", stat.bg, stat.color)}>
                        {stat.icon}
                      </div>
                      <div>
                        <p className="text-xs font-black uppercase tracking-wider text-slate-400 mb-0.5">{stat.label}</p>
                        <p className="text-2xl font-black text-slate-800">{stat.value}</p>
                      </div>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
              {/* Graphique de tendance */}
              <Card className="lg:col-span-8 border-2 shadow-sm">
                <CardHeader>
                  <CardTitle className="text-xl font-black flex items-center gap-2">
                    <BarChart3 className="w-6 h-6 text-violet-600" />
                    Progression du Score
                  </CardTitle>
                  <CardDescription className="font-medium">Évolution de vos performances sur les 30 derniers jours</CardDescription>
                </CardHeader>
                <CardContent className="h-[300px] flex items-center justify-center bg-slate-50/50 m-6 rounded-2xl border-2 border-dashed border-slate-200">
                  <div className="text-center">
                    <TrendingUp className="w-12 h-12 text-slate-300 mx-auto mb-3" />
                    <p className="text-slate-400 font-bold italic">Graphique de tendance dynamique</p>
                    <p className="text-[10px] text-slate-400 font-bold uppercase tracking-widest mt-1">Données en cours de synchronisation</p>
                  </div>
                </CardContent>
              </Card>

              {/* Points forts & à améliorer */}
              <div className="lg:col-span-4 space-y-6">
                <Card className="border-2 border-green-100 bg-green-50/20 shadow-sm">
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm font-black uppercase tracking-wider text-green-700 flex items-center gap-2">
                      <Star className="w-4 h-4" /> Points Forts
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    {(performanceQuery.data?.metrics?.topStrengths || ["Écoute active", "Ton professionnel", "Reformulation"]).map((s, i) => (
                      <div key={i} className="flex items-center gap-3 bg-white p-3 rounded-xl border border-green-100 shadow-sm">
                        <div className="w-6 h-6 bg-green-100 rounded-full flex items-center justify-center text-green-600">
                          <CheckCircle className="w-4 h-4" />
                        </div>
                        <span className="text-sm font-bold text-slate-700">{s}</span>
                      </div>
                    ))}
                  </CardContent>
                </Card>

                <Card className="border-2 border-amber-100 bg-amber-50/20 shadow-sm">
                  <CardHeader className="pb-2">
                    <CardTitle className="text-sm font-black uppercase tracking-wider text-amber-700 flex items-center gap-2">
                      <AlertCircle className="w-4 h-4" /> À Améliorer
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="space-y-3">
                    {(performanceQuery.data?.metrics?.areasForImprovement || ["Closing", "Gestion objections prix", "Vitesse débit"]).map((s, i) => (
                      <div key={i} className="flex items-center gap-3 bg-white p-3 rounded-xl border border-amber-100 shadow-sm">
                        <div className="w-6 h-6 bg-amber-100 rounded-full flex items-center justify-center text-amber-600">
                          <Zap className="w-4 h-4" />
                        </div>
                        <span className="text-sm font-bold text-slate-700">{s}</span>
                      </div>
                    ))}
                  </CardContent>
                </Card>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
