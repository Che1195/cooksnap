import { describe, expect, it } from "vitest";
import { api } from "./_generated/api";
import { ALICE, BOB, makeTest } from "./test.setup";

const scraped = { title: "P", image: null, ingredients: ["a"], instructions: ["b"], sourceUrl: "", tags: [] as string[] };

describe("images", () => {
  it("attaches an uploaded file and deletes the one it replaces", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    await alice.mutation(api.users.ensure, {});
    const recipeId = await alice.mutation(api.recipes.create, scraped);
    const first = await t.run((ctx) => ctx.storage.store(new Blob(["one"])));
    const second = await t.run((ctx) => ctx.storage.store(new Blob(["two"])));

    const url = await alice.mutation(api.images.attach, { recipeId, storageId: first, expectedImage: null });
    expect(url).toBeTruthy();
    expect(await t.run((ctx) => ctx.db.get(recipeId))).toMatchObject({ imageStorageId: first, image: url });

    await alice.mutation(api.images.attach, { recipeId, storageId: second, expectedImage: url });
    expect((await t.run((ctx) => ctx.db.get(recipeId)))?.imageStorageId).toBe(second);
    expect(await t.run((ctx) => ctx.storage.getUrl(first))).toBeNull();
    expect(await t.run((ctx) => ctx.storage.getUrl(second))).not.toBeNull();
  });

  it.each(["replace", "remove", "attach newer"] as const)(
    "keeps the latest image when a delayed upload finishes after %s", async (change) => {
      const t = makeTest();
      const alice = t.withIdentity(ALICE);
      await alice.mutation(api.users.ensure, {});
      const source = "https://example.com/original.jpg";
      const replacement = "https://example.com/replacement.jpg";
      const recipeId = await alice.mutation(api.recipes.create, { ...scraped, image: source });
      const delayed = await t.run((ctx) => ctx.storage.store(new Blob(["old"])));
      await alice.mutation(api.images.setRecipeImage, {
        id: recipeId, image: change === "remove" ? null : replacement,
      });
      const newer = change === "attach newer"
        ? await t.run((ctx) => ctx.storage.store(new Blob(["new"]))) : undefined;
      if (newer) {
        await alice.mutation(api.images.attach, { recipeId, storageId: newer, expectedImage: replacement });
      }
      const before = await t.run((ctx) => ctx.db.get(recipeId));
      await expect(alice.mutation(api.images.attach, {
        recipeId, storageId: delayed, expectedImage: source,
      })).rejects.toThrow("Recipe image changed");
      await alice.mutation(api.images.discard, { storageId: delayed });
      expect(await t.run((ctx) => ctx.db.get(recipeId))).toEqual(before);
      expect(await t.run((ctx) => ctx.storage.getUrl(delayed))).toBeNull();
      if (newer) expect(await t.run((ctx) => ctx.storage.getUrl(newer))).not.toBeNull();
    },
  );

  it("saves an unchanged source after an unrelated recipe edit", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    await alice.mutation(api.users.ensure, {});
    const source = "https://example.com/original.jpg";
    const recipeId = await alice.mutation(api.recipes.create, { ...scraped, image: source });
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob(["image"])));
    await alice.mutation(api.recipes.update, { id: recipeId, updates: { title: "New title" } });
    const image = await alice.mutation(api.images.attach, { recipeId, storageId, expectedImage: source });
    expect(await t.run((ctx) => ctx.db.get(recipeId))).toMatchObject({ title: "New title", image, imageStorageId: storageId });
  });

  it("refuses a storage id another user's recipe already points at", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    const bob = t.withIdentity(BOB);
    await alice.mutation(api.users.ensure, {});
    await bob.mutation(api.users.ensure, {});
    const aliceRecipe = await alice.mutation(api.recipes.create, scraped);
    const bobRecipe = await bob.mutation(api.recipes.create, scraped);
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob(["shared"])));

    await alice.mutation(api.images.attach, { recipeId: aliceRecipe, storageId, expectedImage: null });
    await expect(bob.mutation(api.images.attach, { recipeId: bobRecipe, storageId, expectedImage: null })).rejects.toThrow("File not found");
    expect((await t.run((ctx) => ctx.db.get(bobRecipe)))?.imageStorageId).toBeUndefined();
    // Alice's file survives the rejected attach.
    expect(await t.run((ctx) => ctx.storage.getUrl(storageId))).not.toBeNull();
  });

  it("refuses a storage id already attached to any of the caller's recipes", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    await alice.mutation(api.users.ensure, {});
    const recipeId = await alice.mutation(api.recipes.create, scraped);
    const otherRecipe = await alice.mutation(api.recipes.create, scraped);
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob(["shared"])));
    const image = await alice.mutation(api.images.attach, { recipeId, storageId, expectedImage: null });

    await expect(alice.mutation(api.images.attach, {
      recipeId: otherRecipe, storageId, expectedImage: null,
    })).rejects.toThrow("File not found");
    await expect(alice.mutation(api.images.attach, {
      recipeId, storageId, expectedImage: image,
    })).rejects.toThrow("File not found");
    expect(await t.run((ctx) => ctx.db.get(recipeId))).toMatchObject({ imageStorageId: storageId, image });
    expect((await t.run((ctx) => ctx.db.get(otherRecipe)))?.imageStorageId).toBeUndefined();
    expect(await t.run((ctx) => ctx.storage.getUrl(storageId))).toBe(image);
  });

  it("rejects attaching to a recipe the caller does not own", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    const bob = t.withIdentity(BOB);
    await alice.mutation(api.users.ensure, {});
    await bob.mutation(api.users.ensure, {});
    const aliceRecipe = await alice.mutation(api.recipes.create, scraped);
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob(["x"])));
    await expect(bob.mutation(api.images.attach, { recipeId: aliceRecipe, storageId, expectedImage: null })).rejects.toThrow("Recipe not found");
  });

  it("discard deletes an unreferenced file and leaves a referenced one alone", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    await alice.mutation(api.users.ensure, {});
    const recipeId = await alice.mutation(api.recipes.create, scraped);
    const orphan = await t.run((ctx) => ctx.storage.store(new Blob(["orphan"])));
    const attached = await t.run((ctx) => ctx.storage.store(new Blob(["attached"])));
    await alice.mutation(api.images.attach, { recipeId, storageId: attached, expectedImage: null });

    await alice.mutation(api.images.discard, { storageId: orphan });
    expect(await t.run((ctx) => ctx.storage.getUrl(orphan))).toBeNull();

    await alice.mutation(api.images.discard, { storageId: attached });
    expect(await t.run((ctx) => ctx.storage.getUrl(attached))).not.toBeNull();
    expect((await t.run((ctx) => ctx.db.get(recipeId)))?.imageStorageId).toBe(attached);
  });

  it("requires a signed-in user for uploads and discards", async () => {
    const t = makeTest();
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob(["x"])));
    await expect(t.mutation(api.images.generateUploadUrl, {})).rejects.toThrow("Unauthenticated");
    await expect(t.mutation(api.images.discard, { storageId })).rejects.toThrow("Unauthenticated");
    expect(await t.run((ctx) => ctx.storage.getUrl(storageId))).not.toBeNull();
  });
});
