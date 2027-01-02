import { expect, it } from "vitest";
import { startNextBundle } from "../src/authoring.js";
import { studio } from "./next-live-studio.js";

// #2605: a signed-in page start on a host that joined its files. This process opts in, as the host
// commands do; other browser tests keep the separate files.
startNextBundle();

const named = /^\/next\/(?:[A-Za-z0-9_-]+\.[A-Z0-9]{8}\.js|(?:styles|page)\.[0-9a-f]{16}\.(?:js|css))$/u;
// Written by a route, so still read by address.
const generated = ["/collaboration-client.js", "/ev24-lower-third-schema.js", "/ev24-table-schema.js"];

it("asks for a few named files, shows loading then the whole script, and keeps the files", async () => {
  await studio(["First row"], async ({ open }) => {
    const asked: string[] = [];
    const page = await open("editor", "", async tab => {
      tab.on("request", request => { asked.push(new URL(request.url()).pathname + new URL(request.url()).search); });
      await tab.addInitScript(() => {
        const between: string[] = [];
        Object.assign(window, { veraBetween: between });
        const sample = () => {
          const frame = document.getElementById("next-frame"), status = document.getElementById("next-status");
          if (frame && status) {
            const opening = frame.dataset.opening !== undefined;
            const loading = opening && status.textContent === "Loading project…" && !!status.querySelector(".vera-logo");
            const script = !opening && !!frame.querySelector("#z20-script [data-prose]") && document.fonts.check("16px Inter");
            if (!loading && !script) between.push(`${opening} ${frame.dataset.state} ${status.textContent}`);
          }
          requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
      });
    });
    const paths = asked.map(address => address.split("?")[0]!);
    const scripts = paths.filter(path => path.endsWith(".js"));
    expect(scripts.filter(path => !named.test(path) && !generated.includes(path))).toEqual([]);
    expect(scripts.length).toBeLessThan(40);
    expect(asked.filter(address => address.split("?")[0]!.endsWith(".css") && !named.test(address) && !address.includes("?v="))).toEqual([]);
    expect(paths).not.toContain("/next/dfz-body-row.generated.css");
    expect(await page.evaluate(() => (window as unknown as { veraBetween: string[] }).veraBetween)).toEqual([]);

    await page.reload();
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    const downloaded = await page.evaluate(() => (performance.getEntriesByType("resource") as PerformanceResourceTiming[])
      .filter(resource => /\.[A-Z0-9]{8}\.js$|(?:styles|page)\.[0-9a-f]{16}\.(?:js|css)$|\?v=/u.test(resource.name))
      .map(resource => [new URL(resource.name).pathname, resource.transferSize] as const));
    expect(downloaded.length).toBeGreaterThan(2);
    expect(downloaded.filter(([, bytes]) => bytes !== 0)).toEqual([]);
  });
}, 90_000);
