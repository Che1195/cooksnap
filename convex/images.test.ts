import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { ALICE, BOB, makeTest } from "./test.setup";
import { signServerProof } from "../src/lib/server-proof";

const SERVER_SECRET = "test-convex-server-secret-images";
const scraped = { title: "P", image: null, ingredients: ["a"], instructions: ["b"], sourceUrl: "", tags: [] as string[] };

beforeEach(() => {
  vi.stubEnv("CONVEX_SERVER_SECRET", SERVER_SECRET);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

async function uploadFor(
  t: ReturnType<typeof makeTest>,
  identity: typeof ALICE | typeof BOB,
  content: string,
  contentType = "image/jpeg",
): Promise<Id<"_storage">> {
  const storageId = await t.run((ctx) => ctx.storage.store(new Blob([content], { type: contentType })));
  const serverProof = await signServerProof(
    "image:register",
    identity.subject,
    `${storageId}:${contentType}`,
    SERVER_SECRET,
  );
  await t.withIdentity(identity).mutation(api.images.registerUpload, {
    storageId,
    contentType,
    serverProof,
  });
  return storageId;
}

describe("images", () => {
  it("attaches an owner-registered pending file, clears its pending record, and deletes the one it replaces", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    await alice.mutation(api.users.ensure, {});
    const recipeId = await alice.mutation(api.recipes.create, scraped);
    const first = await uploadFor(t, ALICE, "one");
    const second = await uploadFor(t, ALICE, "two");

    const url = await alice.mutation(api.images.attach, { recipeId, storageId: first, expectedImage: null });
    expect(url).toBeTruthy();
    expect(await t.run((ctx) => ctx.db.get(recipeId))).toMatchObject({ imageStorageId: first, image: url });
    expect(await t.run((ctx) => ctx.db.query("pendingImageUploads").collect())).toHaveLength(1);

    await alice.mutation(api.images.attach, { recipeId, storageId: second, expectedImage: url });
    expect((await t.run((ctx) => ctx.db.get(recipeId)))?.imageStorageId).toBe(second);
    expect(await t.run((ctx) => ctx.storage.getUrl(first))).toBeNull();
    expect(await t.run((ctx) => ctx.storage.getUrl(second))).not.toBeNull();
    expect(await t.run((ctx) => ctx.db.query("pendingImageUploads").collect())).toHaveLength(0);
  });

  it("blocks another user from attaching, discarding, or re-registering a foreign pending upload", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    const bob = t.withIdentity(BOB);
    await alice.mutation(api.users.ensure, {});
    await bob.mutation(api.users.ensure, {});
    const aliceRecipe = await alice.mutation(api.recipes.create, scraped);
    const bobRecipe = await bob.mutation(api.recipes.create, scraped);

    const alicePending = await uploadFor(t, ALICE, "alice-private-photo");

    // Bob cannot attach Alice's pending upload to Bob's recipe.
    await expect(
      bob.mutation(api.images.attach, { recipeId: bobRecipe, storageId: alicePending, expectedImage: null }),
    ).rejects.toThrow("File not found");

    // Bob cannot discard Alice's pending upload.
    await expect(
      bob.mutation(api.images.discard, { storageId: alicePending }),
    ).rejects.toThrow("File not found");

    // Bob cannot steal ownership even with a server proof for Bob's subject.
    const bobProof = await signServerProof("image:register", BOB.subject, `${alicePending}:image/jpeg`, SERVER_SECRET);
    await expect(
      bob.mutation(api.images.registerUpload, { storageId: alicePending, contentType: "image/jpeg", serverProof: bobProof }),
    ).rejects.toThrow("File not found");

    // Alice's pending blob survives intact and Alice can still attach it.
    expect(await t.run((ctx) => ctx.storage.getUrl(alicePending))).not.toBeNull();
    const url = await alice.mutation(api.images.attach, {
      recipeId: aliceRecipe,
      storageId: alicePending,
      expectedImage: null,
    });
    expect(url).toBeTruthy();
    expect((await t.run((ctx) => ctx.db.get(aliceRecipe)))?.imageStorageId).toBe(alicePending);
    expect((await t.run((ctx) => ctx.db.get(bobRecipe)))?.imageStorageId).toBeUndefined();
  });

  it("refuses unregistered blobs and forged server proofs on registerUpload, attach, and discard", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    await alice.mutation(api.users.ensure, {});
    const recipeId = await alice.mutation(api.recipes.create, scraped);
    const unregistered = await t.run((ctx) => ctx.storage.store(new Blob(["unregistered"])));

    await expect(
      alice.mutation(api.images.registerUpload, { storageId: unregistered, contentType: "image/jpeg", serverProof: "0".repeat(64) }),
    ).rejects.toThrow("Unauthorized server upload registration");
    await expect(
      alice.mutation(api.images.attach, { recipeId, storageId: unregistered, expectedImage: null }),
    ).rejects.toThrow("File not found");
    await expect(
      alice.mutation(api.images.discard, { storageId: unregistered }),
    ).rejects.toThrow("File not found");
    expect(await t.run((ctx) => ctx.storage.getUrl(unregistered))).not.toBeNull();
  });

  it.each(["replace", "remove", "attach newer"] as const)(
    "keeps the latest image when a delayed upload finishes after %s", async (change) => {
      const t = makeTest();
      const alice = t.withIdentity(ALICE);
      await alice.mutation(api.users.ensure, {});
      const source = "https://example.com/original.jpg";
      const replacement = "https://example.com/replacement.jpg";
      const recipeId = await alice.mutation(api.recipes.create, { ...scraped, image: source });
      const delayed = await uploadFor(t, ALICE, "old");
      await alice.mutation(api.images.setRecipeImage, {
        id: recipeId, image: change === "remove" ? null : replacement,
      });
      const newer = change === "attach newer"
        ? await uploadFor(t, ALICE, "new") : undefined;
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
    const storageId = await uploadFor(t, ALICE, "image");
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
    const storageId = await uploadFor(t, ALICE, "shared");

    await alice.mutation(api.images.attach, { recipeId: aliceRecipe, storageId, expectedImage: null });
    await expect(bob.mutation(api.images.attach, { recipeId: bobRecipe, storageId, expectedImage: null })).rejects.toThrow("File not found");
    expect((await t.run((ctx) => ctx.db.get(bobRecipe)))?.imageStorageId).toBeUndefined();
    // Alice's file survives the rejected attach.
    expect(await t.run((ctx) => ctx.storage.getUrl(storageId))).not.toBeNull();
  });

  it("refuses a storage id already attached to any of the caller's recipes and preserves legacy shared references on replace/delete", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    await alice.mutation(api.users.ensure, {});
    const recipeId = await alice.mutation(api.recipes.create, scraped);
    const otherRecipe = await alice.mutation(api.recipes.create, scraped);
    const storageId = await uploadFor(t, ALICE, "shared");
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

    // Even if two same-owner recipes share a blob from legacy data, replacing the first keeps the blob alive for the second.
    await t.run((ctx) => ctx.db.patch(otherRecipe, { imageStorageId: storageId, image }));
    const replacement = await uploadFor(t, ALICE, "replacement");
    await alice.mutation(api.images.attach, { recipeId, storageId: replacement, expectedImage: image });
    expect(await t.run((ctx) => ctx.storage.getUrl(storageId))).toBe(image);
    await alice.mutation(api.recipes.remove, { id: otherRecipe });
    expect(await t.run((ctx) => ctx.storage.getUrl(storageId))).toBeNull();
  });

  it("rejects attaching to a recipe the caller does not own", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    const bob = t.withIdentity(BOB);
    await alice.mutation(api.users.ensure, {});
    await bob.mutation(api.users.ensure, {});
    const aliceRecipe = await alice.mutation(api.recipes.create, scraped);
    const storageId = await uploadFor(t, BOB, "x");
    await expect(bob.mutation(api.images.attach, { recipeId: aliceRecipe, storageId, expectedImage: null })).rejects.toThrow("Recipe not found");
  });

  it("discard deletes an owned pending file and leaves an owned referenced file alone", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    await alice.mutation(api.users.ensure, {});
    const recipeId = await alice.mutation(api.recipes.create, scraped);
    const orphan = await uploadFor(t, ALICE, "orphan");
    const attached = await uploadFor(t, ALICE, "attached");
    await alice.mutation(api.images.attach, { recipeId, storageId: attached, expectedImage: null });

    await alice.mutation(api.images.discard, { storageId: orphan });
    expect(await t.run((ctx) => ctx.storage.getUrl(orphan))).toBeNull();
    expect(await t.run((ctx) => ctx.db.query("pendingImageUploads").collect())).toHaveLength(0);

    await alice.mutation(api.images.discard, { storageId: attached });
    expect(await t.run((ctx) => ctx.storage.getUrl(attached))).not.toBeNull();
    expect((await t.run((ctx) => ctx.db.get(recipeId)))?.imageStorageId).toBe(attached);
  });

  it("requires a signed-in user and server proof for upload URLs, and rejects non-image or oversized blobs", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    await alice.mutation(api.users.ensure, {});
    const storageId = await t.run((ctx) => ctx.storage.store(new Blob(["x"])));
    const nonce = "nonce-1234567890abcdef";
    const validUploadProof = await signServerProof("image:upload-url", ALICE.subject, nonce, SERVER_SECRET);

    await expect(
      t.mutation(api.images.generateUploadUrl, { nonce, serverProof: validUploadProof }),
    ).rejects.toThrow("Unauthenticated");
    await expect(t.mutation(api.images.discard, { storageId })).rejects.toThrow("Unauthenticated");
    expect(await t.run((ctx) => ctx.storage.getUrl(storageId))).not.toBeNull();

    // Direct client call without valid server proof is rejected.
    await expect(
      alice.mutation(api.images.generateUploadUrl, { nonce, serverProof: "0".repeat(64) }),
    ).rejects.toThrow("Unauthorized server upload");

    // Valid server proof returns an upload URL.
    const uploadUrl = await alice.mutation(api.images.generateUploadUrl, {
      nonce,
      serverProof: validUploadProof,
    });
    expect(uploadUrl).toBeTruthy();

    // Rejects non-image contentType and refuses to register it as pending.
    const htmlId = await t.run((ctx) => ctx.storage.store(new Blob(["<html></html>"])));
    const htmlProof = await signServerProof("image:register", ALICE.subject, `${htmlId}:text/html`, SERVER_SECRET);
    await expect(
      alice.mutation(api.images.registerUpload, {
        storageId: htmlId,
        contentType: "text/html",
        serverProof: htmlProof,
      }),
    ).rejects.toThrow("Unsupported or oversized image");
    expect(await t.run((ctx) => ctx.db.query("pendingImageUploads").collect())).toHaveLength(0);

    // Rejects blobs over 5 MB and refuses to register them as pending.
    const hugeId = await t.run((ctx) =>
      ctx.storage.store(new Blob([new Uint8Array(5 * 1024 * 1024 + 1)])),
    );
    const hugeProof = await signServerProof("image:register", ALICE.subject, `${hugeId}:image/jpeg`, SERVER_SECRET);
    await expect(
      alice.mutation(api.images.registerUpload, {
        storageId: hugeId,
        contentType: "image/jpeg",
        serverProof: hugeProof,
      }),
    ).rejects.toThrow("Unsupported or oversized image");
    expect(await t.run((ctx) => ctx.db.query("pendingImageUploads").collect())).toHaveLength(0);
  });

  it("caps concurrent pending uploads per user", async () => {
    const t = makeTest();
    const alice = t.withIdentity(ALICE);
    await alice.mutation(api.users.ensure, {});
    for (let i = 0; i < 25; i++) {
      await uploadFor(t, ALICE, `img-${i}`);
    }
    const nonce = "nonce-cap-check-123456";
    const proof = await signServerProof("image:upload-url", ALICE.subject, nonce, SERVER_SECRET);
    await expect(
      alice.mutation(api.images.generateUploadUrl, { nonce, serverProof: proof }),
    ).rejects.toThrow("Too many image uploads in progress");
  });
});
