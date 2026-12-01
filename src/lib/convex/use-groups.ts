"use client";

import { useMemo } from "react";
import { useMutation, useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { useConvexReady } from "./use-ready";
import type { RecipeGroup } from "@/types";

export function useGroups(): RecipeGroup[] | undefined {
  const ready = useConvexReady();
  return useQuery(api.recipeGroups.list, ready ? {} : "skip");
}

/** Recipe ids per group id. Groups with no members are omitted. */
export function useGroupMembers(): Record<string, string[]> | undefined {
  const ready = useConvexReady();
  return useQuery(api.recipeGroups.members, ready ? {} : "skip");
}

export function useGroupActions() {
  const create = useMutation(api.recipeGroups.create);
  const update = useMutation(api.recipeGroups.update);
  const remove = useMutation(api.recipeGroups.remove);
  const addRecipe = useMutation(api.recipeGroups.addRecipe);
  const removeRecipe = useMutation(api.recipeGroups.removeRecipe);
  return useMemo(
    () => ({
      /** Resolves to the new group's id so callers can act on it immediately. */
      createGroup: async (name: string, icon?: string): Promise<string> => create({ name, icon }),
      updateGroup: async (
        id: string,
        updates: Partial<Pick<RecipeGroup, "name" | "icon" | "sortOrder">>,
      ): Promise<void> => {
        await update({ id: id as Id<"recipeGroups">, updates });
      },
      deleteGroup: async (id: string): Promise<void> => {
        await remove({ id: id as Id<"recipeGroups"> });
      },
      addRecipeToGroup: async (groupId: string, recipeId: string): Promise<void> => {
        await addRecipe({ groupId: groupId as Id<"recipeGroups">, recipeId: recipeId as Id<"recipes"> });
      },
      removeRecipeFromGroup: async (groupId: string, recipeId: string): Promise<void> => {
        await removeRecipe({ groupId: groupId as Id<"recipeGroups">, recipeId: recipeId as Id<"recipes"> });
      },
    }),
    [create, update, remove, addRecipe, removeRecipe],
  );
}
