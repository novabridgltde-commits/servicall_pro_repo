import { test, expect } from "@playwright/test";

/**
 * E2E TEST — Authentication Flow
 * ✅ PHASE 3 — Tâche 5 : Tests E2E
 */
test.describe("Authentication", () => {
  test("should show login page", async ({ page }) => {
    await page.goto("/auth/login");
    // On vérifie la présence du titre ou d'un élément clé de la page de login
    await expect(page).toHaveTitle(/ServiCall/i);
    await expect(page.locator("text=Connexion")).toBeVisible();
  });

  test("should show error on invalid login", async ({ page }) => {
    await page.goto("/auth/login");
    await page.fill('input[name="email"]', "invalid@example.com");
    await page.fill('input[name="password"]', "wrongpassword");
    await page.click('button[type="submit"]');
    
    // On s'attend à un message d'erreur (le texte dépend de l'implémentation i18n)
    const errorMsg = page.locator(".error-message, [role='alert']");
    await expect(errorMsg).toBeVisible();
  });
});
