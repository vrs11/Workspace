import { expect, it } from "vitest";
import { updatePreview } from "../../src/features/editor/previewDom";
import { sanitizePreview } from "../../src/features/editor/previewSanitizer";

it("changes a table cell while retaining the table, rows and unchanged text nodes", () => {
  const article = document.createElement("article");
  updatePreview(
    article,
    sanitizePreview(
      "<table><tbody><tr><td>A</td><td>B</td></tr><tr><td>C</td></tr></tbody></table>",
    ),
  );
  const table = article.querySelector("table"),
    rows = [...article.querySelectorAll("tr")];
  const unchanged = rows[0].firstChild!.firstChild;
  updatePreview(
    article,
    sanitizePreview(
      "<table><tbody><tr><td>A</td><td>Updated</td></tr><tr><td>C</td></tr><tr><td>New</td></tr></tbody></table>",
    ),
  );
  expect(article.querySelector("table")).toBe(table);
  expect(article.querySelectorAll("tr")[0]).toBe(rows[0]);
  expect(article.querySelectorAll("tr")[1]).toBe(rows[1]);
  expect(rows[0].firstChild!.firstChild).toBe(unchanged);
  expect(article.textContent).toBe("AUpdatedCNew");
  updatePreview(article, sanitizePreview("<h1>Different document</h1>"));
  expect(article.querySelector("table")).toBeNull();
  expect(article.textContent).toBe("Different document");
});

it("preserves resolved image URLs only while their source is unchanged", () => {
  const article = document.createElement("article");
  updatePreview(
    article,
    sanitizePreview('<p><img src="photo.png" alt="Photo"></p>'),
  );
  const image = article.querySelector("img")!;
  image.src = "workspace-media://localhost/project/token";
  updatePreview(
    article,
    sanitizePreview('<p><img src="photo.png" alt="Updated caption"></p>'),
  );
  expect(article.querySelector("img")).toBe(image);
  expect(image.getAttribute("src")).toBe(
    "workspace-media://localhost/project/token",
  );
  expect(image.alt).toBe("Updated caption");
  updatePreview(article, sanitizePreview('<p><img src="other.png"></p>'));
  expect(image.hasAttribute("src")).toBe(false);
  expect(image.dataset.previewImage).toBe("other.png");
});

it("retains expanded details while applying sanitized attributes and removing obsolete nodes", () => {
  const article = document.createElement("article");
  updatePreview(
    article,
    sanitizePreview(
      "<details><summary>Title</summary><p>Text</p></details><p>Remove</p>",
    ),
  );
  const details = article.querySelector("details")!;
  details.open = true;
  updatePreview(
    article,
    sanitizePreview(
      '<details onclick="bad()"><summary>Title</summary><p>New</p></details>',
    ),
  );
  expect(details.open).toBe(true);
  expect(details.hasAttribute("onclick")).toBe(false);
  expect(article.children).toHaveLength(1);
  expect(details.textContent).toBe("TitleNew");
});
