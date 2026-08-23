import {
  DEFAULT_ORCHESTRATOR_MODEL,
  recipeSettingsSchema,
  type ErrorResponse,
  type PromptRecipe,
  type RecipeSettings,
} from './contracts.ts'

export type RecipeSettingsSource = Partial<Omit<RecipeSettings, 'referenceCount'>> & {
  referenceCount?: number
}

/** Normalize current or historical generation parameters for durable recipe storage. */
export function toRecipeSettings(source: RecipeSettingsSource): RecipeSettings {
  const promptMode = source.promptMode ?? 'preserve'
  const format = source.format ?? 'png'
  return recipeSettingsSchema.parse({
    promptMode,
    orchestratorModel: source.orchestratorModel ?? DEFAULT_ORCHESTRATOR_MODEL,
    quality: source.quality ?? 'auto',
    size: source.size ?? 'auto',
    format,
    moderation: promptMode === 'direct'
      ? 'provider_default'
      : source.moderation === 'auto' ? 'auto' : 'low',
    background: source.background ?? 'auto',
    encodingQuality: format === 'png' ? null : source.encodingQuality ?? 90,
    n: source.n ?? 1,
    useQualityGuide: promptMode === 'adaptive' && source.useQualityGuide === true,
    useStyleGuide: promptMode === 'adaptive' && source.useStyleGuide === true,
    useWebSearch: promptMode !== 'direct' && source.useWebSearch === true,
    additionalOrchestratorInstructions: promptMode === 'preserve'
      ? source.additionalOrchestratorInstructions ?? null
      : null,
    referenceCount: source.referenceCount ?? 0,
  })
}

/** Convert a recipe into the established composer restore contract. */
export function recipeToComposerRestore(
  recipe: PromptRecipe,
): NonNullable<ErrorResponse['restore']> {
  const settings = recipe.settings
  return {
    prompt: recipe.prompt,
    promptMode: settings.promptMode,
    orchestratorModel: settings.orchestratorModel,
    quality: settings.quality,
    size: settings.size,
    format: settings.format,
    moderation: settings.moderation,
    background: settings.background,
    ...(settings.encodingQuality === null ? {} : { encodingQuality: settings.encodingQuality }),
    n: settings.n,
    useQualityGuide: settings.useQualityGuide,
    useStyleGuide: settings.useStyleGuide,
    useWebSearch: settings.useWebSearch,
    ...(settings.additionalOrchestratorInstructions
      ? { additionalOrchestratorInstructions: settings.additionalOrchestratorInstructions }
      : {}),
  }
}
