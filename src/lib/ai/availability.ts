/** Build-time opt-in for the Practice Assistant UI. */
export function isPracticeAssistantEnabled(): boolean {
  return import.meta.env.VITE_ENABLE_PRACTICE_ASSISTANT === "true";
}

export function canOpenPracticeAssistant(search: string): boolean {
  if (!isPracticeAssistantEnabled()) return false;
  const tab = new URLSearchParams(search).get("tab");
  return (
    tab === "catalog" ||
    tab === "repertoire" ||
    tab === "practice" ||
    tab === "analysis"
  );
}
