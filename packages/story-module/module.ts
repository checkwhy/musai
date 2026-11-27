import { packs } from "@musai/packs";
import { respond, respondError } from "musai.world/errors.ts";

const MODEL = "musai.world";
const NAME = "musai.story";

const CONTRIBUTIONS = [
  {
    kind: MODEL + "/vocabulary",
    id: NAME + "/story",
    version: "1",
    input: {
      file: packs.story.file,
      text: packs.story.text,
      views: [
        { view: "exposed", title: "lies exposed, as the story may mean" },
        { view: "clues", title: "clues held, by secret and holder" },
        { view: "clue-total", title: "clues held, by secret" },
      ],
    },
    output: true,
    documentation:
      "a story's things over a world: who an event finds there, a secret reaching past its keepers or closed by the clues one holder holds, a lie told true or unknowing or later exposed, a want neither met nor given up",
  },
];

/** The envelope's one export: the module only describes the vocabulary it brings to a build. */
export function invoke(requestBytes: Uint8Array): Uint8Array {
  const request = JSON.parse(new TextDecoder().decode(requestBytes)) as {
    readonly contribution: string;
    readonly id: string;
  };
  if (request.contribution === "describe") {
    return respond(CONTRIBUTIONS);
  }
  return respondError("unknown-contribution", { id: request.id }, request.id + " names no contribution of " + NAME);
}
