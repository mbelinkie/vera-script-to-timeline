import type { Browser, Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CAPTURE_PROFILE_V2 } from "../src/profile.js";
import { everyPaintedImageIsWhole } from "../src/whole-images.js";
import { launchCaptureBrowser, newCaptureContext } from "../src/worker.js";
import { colorTile } from "./support/watch-service.js";

// The rule alone, on one page, so many shapes stay cheap. What it does to a
// capture is covered in ordinary-page-pdf.browser.test.ts.
const picture = colorTile([180, 60, 40], 64);
const place = "position:absolute;left:300px;top:300px;width:300px;height:200px;";
const photo = (css: string, inside = "", after = "") =>
  `<div style='${place}background:url(${picture}) 0 0/100% 100% no-repeat;${css}'>${inside}</div>${after}`;
const plain = (css: string) => `<div style="${place}${css}"></div>`;
const style = (css: string) => `<style>${css}</style>`;

const whole: [string, string][] = [
  ["a stretched photo", photo("")],
  ["a moved box", photo("transform:translateX(20px)")],
  ["a box on its own layer", photo("transform:translateZ(0)")],
  ["an ordinary outline", photo("outline:2px solid red")],
  ["a photo clear of border and padding", photo("border:20px solid black;background-origin:border-box;background-clip:content-box;padding:30px;background-size:20px 20px;background-position:60px 60px")],
  ["a photo at the right edge", photo("background-size:auto;background-position:right top")],
  ["a size given once", photo("background-size:50px")],
  ["a fixed box", photo("position:fixed")],
  ["a plain box", plain("background:red")],
  ["a marker image with no list item", `<div style="list-style-image:url(${picture})">x</div>`],
  ["an image cursor", `<div style="${place}cursor:url(${picture}),auto">x</div>`],
  ["an unused custom property", `<div style="--p:url(${picture})">x</div>`],
  ["plain form controls", "<input type=file><select><option>a</select><textarea>b</textarea><progress></progress><details><summary>s</summary></details>"],
  ["a photo in an empty table cell", `<table><tr><td style="width:90px;height:90px;background:url(${picture}) no-repeat"></td></tr></table>`],
  ["a picture clear of round corners", `<div style="${place}overflow:hidden;border-radius:30px"><img src="${picture}" style="margin:40px;width:100px"></div>`],
  ["a covered picture in a transparent parent", `<div style="${place}opacity:0"><img src="${picture}"></div>`+plain("background:white")],
  ["a photo on top of a panel", plain("background:white")+photo("width:100px;height:100px;top:310px")],
  ["a contained picture", `<img src="${picture}" style="width:90px;height:30px;object-fit:contain">`],
  ["a picture with padding and a border", `<img src="${picture}" style="padding:5px;border:3px solid">`],
  ["a photo that is not displayed", photo("display:none")],
  ["an SVG background", `<div style='${place}background:url("data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 width=%2220%22 height=%2220%22></svg>") no-repeat'></div>`],
  ["a whole picture inside SVG", `<svg width=200 height=200><foreignObject width=200 height=200><img src="${picture}"></foreignObject></svg>`],
  ["a dialog with no photo", `<dialog id=d>x</dialog><script>d.showModal()</script>`],
  ["a list of suggestions", "<input list=q><datalist id=q><option>a</datalist>"],
];
const unproven: [string, string][] = [
  ["a mirrored box", photo("transform:scaleX(-1)")],
  ["a turned box", photo("rotate:180deg")],
  ["a zoomed box", photo("zoom:1.5")],
  ["a photo split over columns", `<div style="${place}columns:2"><div style="height:300px;background:url(${picture}) 0 0/100% 100%"></div></div>`],
  ["an outline drawn inward", photo("outline:20px solid white;outline-offset:-20px")],
  ["an inset shadow", photo("box-shadow:inset 0 0 0 40px white")],
  ["a photo under its own border", photo("border:20px solid black;background-origin:border-box")],
  ["a photo cut to the content box", photo("padding:30px;background-clip:content-box")],
  ["a photo cut to letters", photo("background-clip:text","Big")],
  ["a blended background", photo("background-color:red;background-blend-mode:multiply")],
  ["a blended box", photo("mix-blend-mode:multiply")],
  ["a background fixed to the page", photo("background-attachment:fixed")],
  ["an image set", `<div style='${place}background:image-set("${picture}" 1x) no-repeat'></div>`],
  ["a position that is not placed", photo("background-size:auto;background-position:right 10px top 5px")],
  ["spaced copies", photo("background-repeat:space")],
  ["a photo one pixel too wide", photo("background-size:301px 200px")],
  ["a photo larger than its box", photo("background-size:auto;width:40px")],
  ["an element replaced by an image", `<div style="${place}content:url(${picture})"></div>`],
  ["an image as generated content", style(`.x::after{content:url(${picture})}`)+"<p class=x>a</p>"],
  ["a reflection through an image", plain(`background:red;-webkit-box-reflect:below 0 url(${picture})`)],
  ["a photo behind a first letter", style(`p::first-letter{background:url(${picture})}`)+"<p>Hello</p>"],
  ["a photo behind inline words", `<p><a style="background:url(${picture})">Hello</a></p>`],
  ["a photo on a file button", style(`::file-selector-button{background:url(${picture})}`)+"<input type=file>"],
  ["a photo behind a placeholder", style(`::placeholder{background:url(${picture})}`)+"<input placeholder=abc>"],
  ["a photo behind table words", `<table><tr><td style="width:90px;height:90px;background:url(${picture}) no-repeat">Words</td></tr></table>`],
  ["a photo behind a table row", `<table><tr style="background:url(${picture}) no-repeat"><td>Words<br>b<br>c<br>d</td></tr></table>`],
  ["a photo under a collapsed border", `<table style="border-collapse:collapse"><tr><td style="border:20px solid;width:90px;height:90px;background:url(${picture}) no-repeat"></td></tr></table>`],
  ["a picture in its parent's round corner", `<div style="${place}overflow:hidden;border-radius:30px"><img src="${picture}" style="width:100px"></div>`],
  ["a round picture", `<img src="${picture}" style="border-radius:50%">`],
  ["elliptical corners", photo("border-radius:20px/40px")],
  ["a faded parent", `<div style="${place}opacity:.5"><img src="${picture}"></div>`],
  ["a neighbour's outline", photo("","",`<div style="position:absolute;left:300px;top:530px;width:300px;height:10px;outline:60px solid white"></div>`)],
  ["a picture cut by paint containment", `<div style="${place}contain:paint;width:50px"><img src="${picture}"></div>`],
  ["a picture cut by a clip rectangle", `<div style="${place}clip:rect(0,20px,20px,0)"><img src="${picture}"></div>`],
  ["a clip path on the page itself", style("html{clip-path:inset(0 0 0 310px)}")+photo("")],
  ["a photo under an empty child", photo("","<div style='height:50px'></div>")],
  ["a picture larger than its frame", `<img src="${picture}" style="width:30px;height:30px;object-fit:none">`],
  ["a contained picture pushed out", `<img src="${picture}" style="width:90px;height:30px;object-fit:contain;object-position:-40px 0">`],
  ["a picture cropped by its view box", `<img src="${picture}" style="object-view-box:inset(10px)">`],
  ["a photo behind a picture", `<img src="${picture}" style="background:url(${picture})">`],
  ["a neighbour's blur", photo("","",`<div style="position:absolute;left:300px;top:503px;width:300px;height:10px;background:white;filter:blur(9px)"></div>`)],
  ["a photo behind a fieldset", `<fieldset style="background:url(${picture}) no-repeat"><legend>L</legend></fieldset>`],
  ["a photo behind a dialog", `${photo("")}<dialog id=d style="width:1500px;height:900px">x</dialog><script>d.showModal()</script>`],
  ["a photo on a dialog's backdrop", style(`dialog::backdrop{background:url(${picture})}`)+`<dialog id=d>x</dialog><script>d.showModal()</script>`],
  ["a text shadow", photo("","",`<p style="position:absolute;left:300px;top:505px;margin:0;text-shadow:0 -40px 0 white">Words</p>`)],
  ["an image as marker content", style(`li::marker{content:url(${picture})}`)+"<ul><li>a</ul>"],
  ["an SVG image used elsewhere", `<svg><defs><image id=i href="${picture}" width=64 height=64 /></defs><use href="#i"/></svg>`],
];

describe("every painted image is whole", () => {
  let browser: Browser, page: Page;
  beforeAll(async () => {
    browser = await launchCaptureBrowser();
    page = await (await newCaptureContext(browser, CAPTURE_PROFILE_V2)).newPage();
  }, 60_000);
  afterAll(async () => { await browser?.close(); });
  const verdict = async (html: string) => {
    await page.setContent(`<!doctype html><style>html,body {margin:0;width:100%;height:100%;font:20px/28px Arial}</style>${html}`);
    return await everyPaintedImageIsWhole(page);
  };

  it.each(whole)("accepts %s", async (_name, html) => { expect(await verdict(html)).toBe(true); });
  it.each(unproven)("does not accept %s", async (_name, html) => { expect(await verdict(html)).toBe(false); });
});
