import { parseArgs } from "node:util";

export const namePattern = /^[a-z][a-z0-9-]*$/u;

// Validate generator-only arguments. CLI remains the authority for locked input,
// exact selector match, setup actions, browser settling and emitted bytes.
export function outputsFor(args) {
  if (!Array.isArray(args) || !args.length ||
      args.some(arg => typeof arg !== "string" || !arg.length)) {
    throw Error("Expected nonempty lift argv array");
  }
  const { values, tokens } = parseArgs({
    args, strict: true, allowPositionals: false, tokens: true,
    options: {
      design: { type: "string" }, entry: { type: "string" },
      state: { type: "string" }, selector: { type: "string" },
      name: { type: "string" }, mode: { type: "string" },
      setup: { type: "string" }, shell: { type: "boolean" },
      "stop-at": { type: "string", multiple: true }, rules: { type: "string" },
    },
  });
  const seen = new Set();
  for (const token of tokens) {
    if (token.kind !== "option") continue;
    if (seen.has(token.name) && token.name !== "stop-at") {
      throw Error("Duplicate lift flag: " + token.name);
    }
    seen.add(token.name);
  }
  const mode = values.mode ?? "template";
  if (!values.design?.trim() || !values.selector?.trim() ||
      !namePattern.test(values.name ?? "") || !["frame", "template", "structure"].includes(mode) ||
      (values.rules !== undefined && (!["1", "2"].includes(values.rules) || mode !== "template")) ||
      (mode === "structure" && (values.shell || values["stop-at"]?.length)) ||
      (values["stop-at"] ?? []).some(s => !s.trim()) ||
      (values.shell && values["stop-at"]?.length) ||
      (mode === "frame" && (values.shell || values.setup !== undefined || values["stop-at"]?.length))) {
    throw Error("Invalid template generation arguments");
  }
  if (values.setup !== undefined) {
    const steps = JSON.parse(values.setup);
    if (!Array.isArray(steps) || !steps.length || !values.state || values.state === "default") {
      throw Error("Setup requires a named state and nonempty steps");
    }
  }
  const css = values.name + ".generated.css";
  const js = values.name + ".generated.js";
  return mode === "frame" ? [css] : mode === "structure" ? [js] : [css, js];
}

// A family entry captures several states of one region and emits one base stylesheet
// plus a delta per state: {family, args, states: [{name, args}]}. Shared args come
// first; every state gets "--name <family>-<state>" so each member is an ordinary
// template command as far as validation goes.
export const isFamily = entry => entry !== null && typeof entry === "object" && !Array.isArray(entry);

export function familyMembers(spec) {
  if (!isFamily(spec) || Object.keys(spec).sort().join() !== "args,family,states" ||
      !namePattern.test(spec.family) || !Array.isArray(spec.args) ||
      !Array.isArray(spec.states) || spec.states.length < 2) {
    throw Error("Invalid family entry");
  }
  const names = new Set();
  return spec.states.map(state => {
    if (!isFamily(state) || Object.keys(state).sort().join() !== "args,name" ||
        !namePattern.test(state.name) || state.name === "base" || names.has(state.name) ||
        !Array.isArray(state.args)) {
      throw Error("Invalid family state in " + spec.family);
    }
    names.add(state.name);
    const name = spec.family + "-" + state.name;
    const args = [...spec.args, ...state.args, "--name", name];
    if (outputsFor(args).length !== 2) throw Error("Family states are templates: " + name);
    return { name, state: state.name, args };
  });
}

// Required outputs must exist; a delta stylesheet exists only while the state has
// declarations the base does not hold.
export function familyOutputs(spec) {
  const members = familyMembers(spec);
  return {
    required: [spec.family + "-base.generated.css", ...members.map(member => member.name + ".generated.js")],
    optional: members.map(member => member.name + ".generated.css"),
  };
}
