import { kernel, type Source } from "@musai/stave";
import docs from "../packs/docs.stave";
import drill from "../packs/drill.stave";
import prose from "../packs/prose.stave";
import software from "../packs/software.stave";
import story from "../packs/story.stave";
import world from "../packs/world.stave";

export interface Packs {
  readonly kernel: Source;
  readonly world: Source;
  readonly story: Source;
  readonly prose: Source;
  readonly others: readonly Source[];
}

/** The packs this build carries, as their texts: a module reads no file. */
export const packs: Packs = {
  kernel,
  world: { file: "world.stave", text: world },
  story: { file: "story.stave", text: story },
  prose: { file: "prose.stave", text: prose },
  others: [
    { file: "software.stave", text: software },
    { file: "docs.stave", text: docs },
    { file: "drill.stave", text: drill },
  ],
};
