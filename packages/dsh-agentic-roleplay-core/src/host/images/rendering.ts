import { basename, dirname } from 'node:path'
import { ART_DIRECTION_DEFAULTS, type ArtDirection } from '../../shared/art-direction.ts'
import type { Rendering } from './generator.ts'
import { chosenWorkflow, findWorkflow, storyWorkflowSources, worldWorkflowSources, type FoundWorkflow } from './workflows.ts'

/** The roleplay root a story folder (`<root>/sessions/<id>`) belongs to. */
export const rootOfStory = (storyFolder: string): string => dirname(dirname(storyFolder))

/** The roleplay root a world folder belongs to: `<root>/worlds/<folder>`, or `<root>/avatars` for the player avatars. */
export const rootOfWorld = (worldDirectory: string): string => (basename(dirname(worldDirectory)) === 'worlds' ? dirname(dirname(worldDirectory)) : dirname(worldDirectory))

/** How a story's pictures are drawn: its art direction and the library workflow it names. */
export function storyRendering(storyFolder: string, direction: Partial<ArtDirection>): Rendering {
  const workflow = chosenWorkflow(storyWorkflowSources(rootOfStory(storyFolder), storyFolder), { workflow: direction.workflow ?? ART_DIRECTION_DEFAULTS.workflow })
  return { direction, ...(workflow === undefined ? {} : { workflow }) }
}

/** How a world's pictures are drawn while it is authored. */
export function worldRendering(worldDirectory: string, direction: Partial<ArtDirection> | undefined): Rendering {
  const workflow = chosenWorkflow(worldWorkflowSources(rootOfWorld(worldDirectory), worldDirectory), { workflow: direction?.workflow ?? ART_DIRECTION_DEFAULTS.workflow })
  return { ...(direction === undefined ? {} : { direction }), ...(workflow === undefined ? {} : { workflow }) }
}

/** The workflow a story picture records, found again in the story's library. */
export function recordedWorkflow(storyFolder: string, name: string | undefined): FoundWorkflow | undefined {
  return name === undefined ? undefined : findWorkflow(storyWorkflowSources(rootOfStory(storyFolder), storyFolder), name)
}
