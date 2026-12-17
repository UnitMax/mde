import { useEffect } from 'react'
import { create } from 'zustand'
import { sandboxStackLabel, sandboxStackShortLabel, type SandboxRecipe, type SandboxStack } from '@shared/sandbox'

type RecipeName = Pick<SandboxRecipe, 'id' | 'name'>

interface SandboxRecipesStore {
  recipes: RecipeName[]
  /** Reads the recipes' names once; Settings, Sandboxes hands over new ones when it saves. */
  load: () => void
  set: (recipes: readonly RecipeName[]) => void
}

let started = false

/** The names of the person's image recipes, so a custom stack shows its name wherever a sandbox is named. */
export const useSandboxRecipes = create<SandboxRecipesStore>((set) => ({
  recipes: [],
  load: () => {
    if (started) return
    started = true
    // Test windows may have no sandbox API; asking later keeps a missing one from throwing during render.
    Promise.resolve().then(() => window.api.sandbox.settings()).then(
      (settings) => set({ recipes: settings.recipes.map(({ id, name }) => ({ id, name })) }),
      () => { started = false },
    )
  },
  set: (recipes) => set({ recipes: recipes.map(({ id, name }) => ({ id, name })) }),
}))

/** The recipes' names, read once when first asked for. */
export function useSandboxRecipeNames(): RecipeName[] {
  const recipes = useSandboxRecipes((state) => state.recipes)
  const load = useSandboxRecipes((state) => state.load)
  useEffect(() => { load() }, [load])
  return recipes
}

/** A stack's label, with a recipe's current name. */
export function useSandboxStackLabel(stack: SandboxStack | undefined, short = false): string {
  const recipes = useSandboxRecipes((state) => state.recipes)
  const load = useSandboxRecipes((state) => state.load)
  const custom = stack?.startsWith('custom:') ?? false
  useEffect(() => { if (custom) load() }, [custom, load])
  if (!stack) return ''
  return short ? sandboxStackShortLabel(stack, recipes) : sandboxStackLabel(stack, recipes)
}
