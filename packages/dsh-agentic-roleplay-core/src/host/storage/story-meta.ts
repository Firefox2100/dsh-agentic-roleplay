import { COMMANDS_KEY, commandsOf, type StoryCommand } from '../../shared/commands.ts'
import { WORLD_RULES_KEY } from '../../shared/rules.ts'
import { defineCodec, stringArray, type MetadataCodec } from './metadata.ts'

/** The slash commands the story copied from its world. */
export const COMMANDS_CODEC: MetadataCodec<StoryCommand[]> = defineCodec<StoryCommand[]>(COMMANDS_KEY, value => commandsOf(value))

/** The rules the story copied from its world. */
export const RULES_CODEC: MetadataCodec<string[]> = defineCodec<string[]>(WORLD_RULES_KEY, value => stringArray(value))

/** How the story's narration is read aloud, when it says. */
export const NARRATION_VOICE_CODEC: MetadataCodec<string> = defineCodec<string>('roleplay.tts.narrationVoice', value => (typeof value === 'string' ? value : undefined))
