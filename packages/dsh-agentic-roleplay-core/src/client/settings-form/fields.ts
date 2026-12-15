import type { RequestOption } from '@dsh-ai-providers/core'
import { sizeProblem } from '../../shared/art-direction.ts'
import { MODEL_NAME, SETTINGS_SPEC, isTimeZone, type ChatSettings, type EmbeddingOptions, type EmbeddingValue } from '../../shared/settings.ts'

/** The settings the form offers, in the order shown. The rest are in the settings file. */
export const FORM_FIELDS = [
  { path: ['maxRounds'], kind: 'integer', label: 'maxRounds', help: 'maxRoundsHelp' },
  { path: ['maxCharacters'], kind: 'integer', label: 'maxCharacters', help: 'maxCharactersHelp' },
  { path: ['memory', 'flaky'], kind: 'flag', label: 'flaky', help: 'flakyHelp' },
  { path: ['memory', 'recall'], kind: 'integer', label: 'recall', help: 'recallHelp' },
  { path: ['memory', 'overRetrieve'], kind: 'integer', label: 'overRetrieve', help: 'overRetrieveHelp' },
  { path: ['memory', 'associate'], kind: 'integer', label: 'associate', help: 'associateHelp' },
  { path: ['memory', 'diversity'], kind: 'decimal', label: 'diversity', help: 'diversityHelp' },
  { path: ['memory', 'foldedFade'], kind: 'decimal', label: 'foldedFade', help: 'foldedFadeHelp' },
  { path: ['memory', 'lookup'], kind: 'flag', label: 'lookup', help: 'lookupHelp' },
  { path: ['memory', 'lookupCalls'], kind: 'integer', label: 'lookupCalls', help: 'lookupCallsHelp' },
  { path: ['memory', 'verify'], kind: 'flag', label: 'verify', help: 'verifyHelp' },
  { path: ['memory', 'cards'], kind: 'flag', label: 'memoryCards', help: 'memoryCardsHelp' },
  { path: ['memory', 'backlogRounds'], kind: 'integer', label: 'backlogRounds', help: 'backlogRoundsHelp' },
  { path: ['memory', 'claims'], kind: 'choice', label: 'claims', help: 'claimsHelp', choices: [{ value: 'pass', label: 'claimsPass' }, { value: 'keeper', label: 'claimsKeeper' }, { value: 'off', label: 'claimsOff' }] },
  { path: ['authoring', 'enabled'], kind: 'flag', label: 'authoringEnabled', help: 'authoringEnabledHelp' },
  { path: ['authoring', 'perTurn'], kind: 'integer', label: 'authoringPerTurn', help: 'authoringPerTurnHelp' },
  { path: ['authoring', 'thingsPerTurn'], kind: 'integer', label: 'authoringThings', help: 'authoringThingsHelp' },
  { path: ['authoring', 'consolidateAfter'], kind: 'integer', label: 'consolidateAfter', help: 'consolidateAfterHelp' },
  { path: ['clock', 'mode'], kind: 'choice', label: 'clockMode', help: 'clockModeHelp', choices: [{ value: 'simulated', label: 'clockSimulated' }, { value: 'real', label: 'clockReal' }] },
  { path: ['clock', 'timeZone'], kind: 'text', label: 'clockTimeZone', help: 'clockTimeZoneHelp', zone: true, placeholder: 'UTC' },
  { path: ['clock', 'roundSeconds'], kind: 'integer', label: 'clockRoundSeconds', help: 'clockRoundSecondsHelp' },
  { path: ['clock', 'maxSkipDays'], kind: 'integer', label: 'clockMaxSkipDays', help: 'clockMaxSkipDaysHelp' },
  { path: ['rules', 'own'], kind: 'text', label: 'rulesOwn', help: 'rulesOwnHelp', zone: false, placeholder: '', rows: 4 },
  { path: ['pins', 'own'], kind: 'text', label: 'pinsOwn', help: 'pinsOwnHelp', zone: false, placeholder: '', rows: 4 },
  { path: ['director', 'note'], kind: 'text', label: 'directorNote', help: 'directorNoteHelp', zone: false, placeholder: '', rows: 3 },
  { path: ['prompts', 'language'], kind: 'text', label: 'promptsLanguage', help: 'promptsLanguageHelp', zone: false, placeholder: 'en' },
  { path: ['reasoning', 'children'], kind: 'text', label: 'reasoningChildren', help: 'reasoningChildrenHelp', zone: false, placeholder: 'off' },
  { path: ['factions', 'perTurn'], kind: 'integer', label: 'factionsPerTurn', help: 'factionsPerTurnHelp' },
  { path: ['factions', 'everyDays'], kind: 'integer', label: 'factionsEveryDays', help: 'factionsEveryDaysHelp' },
  { path: ['plan', 'auto'], kind: 'flag', label: 'planAuto', help: 'planAutoHelp' },
  { path: ['plan', 'minTurns'], kind: 'integer', label: 'planMinTurns', help: 'planMinTurnsHelp' },
  { path: ['plan', 'everyTurns'], kind: 'integer', label: 'planEveryTurns', help: 'planEveryTurnsHelp' },
  { path: ['plan', 'perPass'], kind: 'integer', label: 'planPerPass', help: 'planPerPassHelp' },
  { path: ['reflection', 'auto'], kind: 'flag', label: 'reflectionAuto', help: 'reflectionAutoHelp' },
  { path: ['reflection', 'everyTurns'], kind: 'integer', label: 'reflectionEveryTurns', help: 'reflectionEveryTurnsHelp' },
  { path: ['reflection', 'onSceneChange'], kind: 'flag', label: 'reflectionOnScene', help: 'reflectionOnSceneHelp' },
  { path: ['reflection', 'sceneDays'], kind: 'integer', label: 'reflectionSceneDays', help: 'reflectionSceneDaysHelp' },
  { path: ['reflection', 'minTurns'], kind: 'integer', label: 'reflectionMinTurns', help: 'reflectionMinTurnsHelp' },
  { path: ['reflection', 'perRun'], kind: 'integer', label: 'reflectionPerRun', help: 'reflectionPerRunHelp' },
  { path: ['reflection', 'minNew'], kind: 'integer', label: 'reflectionMinNew', help: 'reflectionMinNewHelp' },
  { path: ['models', 'characters'], kind: 'text', label: 'modelsCharacters', help: 'modelsCharactersHelp', zone: false, placeholder: 'localai/model-id' },
  { path: ['models', 'background'], kind: 'text', label: 'modelsBackground', help: 'modelsBackgroundHelp', zone: false, placeholder: 'localai/model-id' },
  { path: ['models', 'records'], kind: 'text', label: 'modelsRecords', help: 'modelsRecordsHelp', zone: false, placeholder: 'localai/model-id' },
  { path: ['models', 'suggestions'], kind: 'text', label: 'modelsSuggestions', help: 'modelsSuggestionsHelp', zone: false, placeholder: 'localai/model-id' },
  { path: ['models', 'authoring'], kind: 'text', label: 'modelsAuthoring', help: 'modelsAuthoringHelp', zone: false, placeholder: 'localai/model-id' },
  { path: ['decisions', 'triggers'], kind: 'choice', label: 'decisionsTriggers', help: 'decisionsTriggersHelp', choices: [{ value: 'llm', label: 'decisionLlm' }, { value: 'decision', label: 'decisionDecision' }, { value: 'hybrid', label: 'decisionHybrid' }, { value: 'shadow', label: 'decisionShadow' }] },
  { path: ['decisions', 'reflection'], kind: 'choice', label: 'decisionsReflection', help: 'decisionsReflectionHelp', choices: [{ value: 'llm', label: 'decisionLlm' }, { value: 'decision', label: 'decisionDecision' }, { value: 'hybrid', label: 'decisionHybrid' }, { value: 'shadow', label: 'decisionShadow' }] },
  { path: ['decisions', 'agency'], kind: 'choice', label: 'decisionsAgency', help: 'decisionsAgencyHelp', choices: [{ value: 'off', label: 'decisionOff' }, { value: 'llm', label: 'decisionLlm' }, { value: 'decision', label: 'decisionDecision' }, { value: 'hybrid', label: 'decisionHybrid' }, { value: 'shadow', label: 'decisionShadow' }] },
  { path: ['decisions', 'refusal'], kind: 'choice', label: 'decisionsRefusal', help: 'decisionsRefusalHelp', choices: [{ value: 'off', label: 'decisionOff' }, { value: 'llm', label: 'decisionLlm' }, { value: 'decision', label: 'decisionDecision' }, { value: 'hybrid', label: 'decisionHybrid' }, { value: 'shadow', label: 'decisionShadow' }] },
  { path: ['decisions', 'ledger'], kind: 'choice', label: 'decisionsLedger', help: 'decisionsLedgerHelp', choices: [{ value: 'off', label: 'decisionOff' }, { value: 'llm', label: 'decisionLlm' }, { value: 'decision', label: 'decisionDecision' }, { value: 'hybrid', label: 'decisionHybrid' }, { value: 'shadow', label: 'decisionShadow' }] },
  { path: ['decisions', 'situation'], kind: 'choice', label: 'decisionsSituation', help: 'decisionsSituationHelp', choices: [{ value: 'off', label: 'decisionOff' }, { value: 'llm', label: 'decisionLlm' }, { value: 'decision', label: 'decisionDecision' }, { value: 'hybrid', label: 'decisionHybrid' }, { value: 'shadow', label: 'decisionShadow' }] },
  { path: ['decisions', 'repeats'], kind: 'choice', label: 'decisionsRepeats', help: 'decisionsRepeatsHelp', choices: [{ value: 'off', label: 'decisionOff' }, { value: 'strict', label: 'decisionStrict' }, { value: 'llm', label: 'decisionLlm' }, { value: 'decision', label: 'decisionDecision' }, { value: 'hybrid', label: 'decisionHybrid' }, { value: 'shadow', label: 'decisionShadow' }] },
  { path: ['decisions', 'repeatTurns'], kind: 'integer', label: 'decisionsRepeatTurns', help: 'decisionsRepeatTurnsHelp' },
  { path: ['decisions', 'repeatChars'], kind: 'integer', label: 'decisionsRepeatChars', help: 'decisionsRepeatCharsHelp' },
  { path: ['decisions', 'repeatThreshold'], kind: 'decimal', label: 'decisionsRepeatThreshold', help: 'decisionsRepeatThresholdHelp' },
  { path: ['decisions', 'situationThreshold'], kind: 'decimal', label: 'decisionsSituationThreshold', help: 'decisionsSituationThresholdHelp' },
  { path: ['decisions', 'variables'], kind: 'choice', label: 'decisionsVariables', help: 'decisionsVariablesHelp', choices: [{ value: 'off', label: 'decisionOff' }, { value: 'llm', label: 'decisionLlm' }, { value: 'decision', label: 'decisionDecision' }, { value: 'hybrid', label: 'decisionHybrid' }, { value: 'shadow', label: 'decisionShadow' }] },
  { path: ['decisions', 'reuse'], kind: 'choice', label: 'decisionsReuse', help: 'decisionsReuseHelp', choices: [{ value: 'off', label: 'decisionOff' }, { value: 'on', label: 'decisionOn' }] },
  { path: ['decisions', 'rules'], kind: 'choice', label: 'decisionsRules', help: 'decisionsRulesHelp', choices: [{ value: 'off', label: 'decisionOff' }, { value: 'on', label: 'decisionOn' }] },
  { path: ['decisions', 'errands'], kind: 'choice', label: 'decisionsErrands', help: 'decisionsErrandsHelp', choices: [{ value: 'off', label: 'decisionOff' }, { value: 'on', label: 'decisionOn' }] },
  { path: ['decisions', 'messages'], kind: 'choice', label: 'decisionsMessages', help: 'decisionsMessagesHelp', choices: [{ value: 'off', label: 'decisionOff' }, { value: 'on', label: 'decisionOn' }] },
  { path: ['decisions', 'secrets'], kind: 'choice', label: 'decisionsSecrets', help: 'decisionsSecretsHelp', choices: [{ value: 'off', label: 'decisionOff' }, { value: 'on', label: 'decisionOn' }] },
  { path: ['decisions', 'hooks'], kind: 'choice', label: 'decisionsHooks', help: 'decisionsHooksHelp', choices: [{ value: 'off', label: 'decisionOff' }, { value: 'on', label: 'decisionOn' }] },
  { path: ['decisions', 'lookups'], kind: 'choice', label: 'decisionsLookups', help: 'decisionsLookupsHelp', choices: [{ value: 'off', label: 'decisionOff' }, { value: 'shadow', label: 'decisionShadow' }, { value: 'on', label: 'decisionOn' }] },
  { path: ['decisions', 'gateThreshold'], kind: 'decimal', label: 'decisionsGateThreshold', help: 'decisionsGateThresholdHelp' },
  { path: ['decisions', 'reuseThreshold'], kind: 'decimal', label: 'decisionsReuseThreshold', help: 'decisionsReuseThresholdHelp' },
  { path: ['decisions', 'confidence'], kind: 'decimal', label: 'decisionsConfidence', help: 'decisionsConfidenceHelp' },
  { path: ['triggers', 'enabled'], kind: 'flag', label: 'triggersEnabled', help: 'triggersEnabledHelp' },
  { path: ['triggers', 'maxFires'], kind: 'integer', label: 'triggersMaxFires', help: 'triggersMaxFiresHelp' },
  { path: ['triggers', 'judgedPerTurn'], kind: 'integer', label: 'triggersJudged', help: 'triggersJudgedHelp' },
  { path: ['triggers', 'beatTurns'], kind: 'integer', label: 'triggersBeatTurns', help: 'triggersBeatTurnsHelp' },
  { path: ['triggers', 'cueTurns'], kind: 'integer', label: 'triggersCueTurns', help: 'triggersCueTurnsHelp' },
  { path: ['rewind', 'keepSnapshots'], kind: 'integer', label: 'rewindKeep', help: 'rewindKeepHelp' },
  { path: ['rewind', 'rolls'], kind: 'choice', label: 'rewindRolls', help: 'rewindRollsHelp', choices: [{ value: 'reroll', label: 'rewindRollsReroll' }, { value: 'keep', label: 'rewindRollsKeep' }] },
  { path: ['preview', 'enabled'], kind: 'flag', label: 'previewEnabled', help: 'previewEnabledHelp' },
  { path: ['suggestions', 'count'], kind: 'integer', label: 'suggestionsCount', help: 'suggestionsCountHelp' },
  { path: ['dice', 'visibility'], kind: 'choice', label: 'diceVisibility', help: 'diceVisibilityHelp', choices: [{ value: 'hidden', label: 'diceHidden' }, { value: 'card', label: 'diceCard' }] },
  { path: ['images', 'mode'], kind: 'choice', label: 'imagesMode', help: 'imagesModeHelp', choices: [{ value: 'off', label: 'imagesOff' }, { value: 'manual', label: 'imagesManual' }, { value: 'important', label: 'imagesImportant' }, { value: 'every-turn', label: 'imagesEveryTurn' }] },
  { path: ['images', 'references'], kind: 'choice', label: 'imageReferences', help: 'imageReferencesHelp', choices: [{ value: 'text-only', label: 'imageReferencesText' }, { value: 'prefer-reference', label: 'imageReferencesPrefer' }, { value: 'require-reference', label: 'imageReferencesRequire' }] },
  { path: ['images', 'reuse'], kind: 'flag', label: 'imagesReuse', help: 'imagesReuseHelp' },
  { path: ['images', 'highRes'], kind: 'flag', label: 'imagesHighRes', help: 'imagesHighResHelp' },
  { path: ['images', 'perDay'], kind: 'integer', label: 'imagesPerDay', help: 'imagesPerDayHelp' },
  { path: ['images', 'perStory'], kind: 'integer', label: 'imagesPerStory', help: 'imagesPerStoryHelp' },
  { path: ['aside', 'enabled'], kind: 'flag', label: 'asideEnabled', help: 'asideEnabledHelp' },
  { path: ['aside', 'awareness'], kind: 'choice', label: 'asideAwareness', help: 'asideAwarenessHelp', choices: [{ value: 'story', label: 'asideStory' }, { value: 'full', label: 'asideFull' }] },
  { path: ['music', 'mode'], kind: 'choice', label: 'musicMode', help: 'musicModeHelp', choices: [{ value: 'off', label: 'musicOff' }, { value: 'library', label: 'musicLibrary' }, { value: 'generate', label: 'musicGenerate' }] },
  { path: ['music', 'when'], kind: 'choice', label: 'musicWhen', help: 'musicWhenHelp', choices: [{ value: 'auto', label: 'musicWhenAuto' }, { value: 'idle', label: 'musicWhenIdle' }, { value: 'anytime', label: 'musicWhenAnytime' }, { value: 'manual', label: 'musicWhenManual' }, { value: 'pregenerate', label: 'musicWhenPregenerate' }] },
  { path: ['music', 'perStory'], kind: 'integer', label: 'musicPerStory', help: 'musicPerStoryHelp' },
  { path: ['music', 'seconds'], kind: 'integer', label: 'musicSeconds', help: 'musicSecondsHelp' },
  { path: ['music', 'minTurns'], kind: 'integer', label: 'musicMinTurns', help: 'musicMinTurnsHelp' },
  { path: ['music', 'timeoutSeconds'], kind: 'integer', label: 'musicTimeout', help: 'musicTimeoutHelp' },
  { path: ['music', 'lyrics'], kind: 'flag', label: 'musicLyrics', help: 'musicLyricsHelp' },
  { path: ['music', 'normalize'], kind: 'flag', label: 'musicNormalize', help: 'musicNormalizeHelp' },
  { path: ['images', 'interpret'], kind: 'flag', label: 'imagesInterpret', help: 'imagesInterpretHelp' },
  { path: ['images', 'interpreterModel'], kind: 'text', label: 'imagesInterpreterModel', help: 'imagesInterpreterModelHelp', zone: false, placeholder: 'localai/model-id' },
  { path: ['images', 'captioner'], kind: 'text', label: 'imagesCaptioner', help: 'imagesCaptionerHelp', zone: false, placeholder: 'localai/joycaption' },
  { path: ['images', 'style'], kind: 'text', label: 'imagesStyle', help: 'imagesStyleHelp', zone: false, placeholder: '', rows: 2 },
  { path: ['images', 'setting'], kind: 'text', label: 'imagesSetting', help: 'imagesSettingHelp', zone: false, placeholder: '', rows: 2 },
  { path: ['images', 'negative'], kind: 'text', label: 'imagesNegative', help: 'imagesNegativeHelp', zone: false, placeholder: '', rows: 2 },
  { path: ['images', 'quality'], kind: 'text', label: 'imagesQuality', help: 'imagesQualityHelp', zone: false, placeholder: '' },
  { path: ['images', 'portraitSize'], kind: 'text', label: 'imagesPortraitSize', help: 'imagesSizeHelp', zone: false, placeholder: '832x1216' },
  { path: ['images', 'wideSize'], kind: 'text', label: 'imagesWideSize', help: 'imagesSizeHelp', zone: false, placeholder: '1216x832' },
  { path: ['images', 'squareSize'], kind: 'text', label: 'imagesSquareSize', help: 'imagesSizeHelp', zone: false, placeholder: '1024x1024' },
  { path: ['images', 'steps'], kind: 'integer', label: 'imagesSteps', help: 'imagesStepsHelp' },
  { path: ['images', 'promptStyle'], kind: 'choice', label: 'imagesPromptStyle', help: 'imagesPromptStyleHelp', choices: [{ value: 'natural', label: 'imagesPromptNatural' }, { value: 'tags', label: 'imagesPromptTags' }, { value: 'mixed', label: 'imagesPromptMixed' }] },
  { path: ['images', 'promptTokens'], kind: 'integer', label: 'imagesPromptTokens', help: 'imagesPromptTokensHelp' },
  { path: ['sampling', 'master'], kind: 'decimal', label: 'samplingMaster', help: 'samplingMasterHelp' },
  { path: ['sampling', 'characters'], kind: 'decimal', label: 'samplingCharacters', help: 'samplingCharactersHelp' },
  { path: ['sampling', 'topP'], kind: 'decimal', label: 'samplingTopP', help: 'samplingTopPHelp' },
  { path: ['sampling', 'topK'], kind: 'integer', label: 'samplingTopK', help: 'samplingTopKHelp' },
  { path: ['sampling', 'minP'], kind: 'decimal', label: 'samplingMinP', help: 'samplingMinPHelp' },
  { path: ['sampling', 'frequencyPenalty'], kind: 'decimal', label: 'samplingFrequencyPenalty', help: 'samplingFrequencyPenaltyHelp' },
  { path: ['sampling', 'presencePenalty'], kind: 'decimal', label: 'samplingPresencePenalty', help: 'samplingPresencePenaltyHelp' },
  { path: ['sampling', 'repetitionPenalty'], kind: 'decimal', label: 'samplingRepetitionPenalty', help: 'samplingRepetitionPenaltyHelp' },
  { path: ['sampling', 'suggestions'], kind: 'decimal', label: 'samplingSuggestions', help: 'samplingSuggestionsHelp' },
  { path: ['sampling', 'authoring'], kind: 'decimal', label: 'samplingAuthoring', help: 'samplingAuthoringHelp' },
  { path: ['sampling', 'records'], kind: 'decimal', label: 'samplingRecords', help: 'samplingRecordsHelp' },
  { path: ['sampling', 'tools'], kind: 'choice', label: 'samplingTools', help: 'samplingToolsHelp', choices: [{ value: 'required', label: 'toolsRequired' }, { value: 'auto', label: 'toolsAuto' }] },
  { path: ['sampling', 'masterMaxTokens'], kind: 'integer', label: 'samplingMasterMaxTokens', help: 'samplingMasterMaxTokensHelp' },
  { path: ['sampling', 'maxTokens'], kind: 'integer', label: 'samplingMaxTokens', help: 'samplingMaxTokensHelp' },
  { path: ['sampling', 'shortMaxTokens'], kind: 'integer', label: 'samplingShortMaxTokens', help: 'samplingShortMaxTokensHelp' },
  { path: ['sampling', 'headroom'], kind: 'decimal', label: 'samplingHeadroom', help: 'samplingHeadroomHelp' },
  { path: ['background', 'concurrent'], kind: 'flag', label: 'backgroundConcurrent', help: 'backgroundConcurrentHelp' },
  { path: ['offstage', 'perTurn'], kind: 'integer', label: 'offstagePerTurn', help: 'offstagePerTurnHelp' },
  { path: ['offstage', 'perCharacter'], kind: 'integer', label: 'offstagePerCharacter', help: 'offstagePerCharacterHelp' },
  { path: ['offstage', 'joint'], kind: 'flag', label: 'offstageJoint', help: 'offstageJointHelp' },
  { path: ['offstage', 'summary'], kind: 'flag', label: 'offstageSummary', help: 'offstageSummaryHelp' },
  { path: ['schedule', 'enabled'], kind: 'flag', label: 'scheduleEnabled', help: 'scheduleEnabledHelp' },
  { path: ['autonomy', 'enabled'], kind: 'flag', label: 'autonomyEnabled', help: 'autonomyEnabledHelp' },
  { path: ['autonomy', 'messages'], kind: 'flag', label: 'autonomyMessages', help: 'autonomyMessagesHelp' },
  { path: ['autonomy', 'maxUnanswered'], kind: 'integer', label: 'autonomyMaxUnanswered', help: 'autonomyMaxUnansweredHelp' },
  { path: ['autonomy', 'idleMinutes'], kind: 'integer', label: 'autonomyIdleMinutes', help: 'autonomyIdleMinutesHelp' },
  { path: ['autonomy', 'awayHours'], kind: 'integer', label: 'autonomyAwayHours', help: 'autonomyAwayHoursHelp' },
  { path: ['autonomy', 'chance'], kind: 'decimal', label: 'autonomyChance', help: 'autonomyChanceHelp' },
  { path: ['autonomy', 'decay'], kind: 'decimal', label: 'autonomyDecay', help: 'autonomyDecayHelp' },
  { path: ['autonomy', 'transitionChance'], kind: 'decimal', label: 'autonomyTransition', help: 'autonomyTransitionHelp' },
  { path: ['autonomy', 'messageGapMinutes'], kind: 'integer', label: 'autonomyMessageGap', help: 'autonomyMessageGapHelp' },
  { path: ['context', 'limitTokens'], kind: 'integer', label: 'limitTokens', help: 'limitTokensHelp' },
  { path: ['context', 'limitRatio'], kind: 'percent', label: 'limitRatio', help: 'limitRatioHelp' },
  { path: ['context', 'workingTokens'], kind: 'integer', label: 'workingTokens', help: 'workingTokensHelp' },
  { path: ['context', 'retainRatio'], kind: 'percent', label: 'retainRatio', help: 'retainRatioHelp' },
  { path: ['context', 'shortTermTokens'], kind: 'integer', label: 'shortTermTokens', help: 'shortTermTokensHelp' },
  { path: ['context', 'longTermTokens'], kind: 'integer', label: 'longTermTokens', help: 'longTermTokensHelp' },
  { path: ['context', 'briefSectionTokens'], kind: 'integer', label: 'briefSectionTokens', help: 'briefSectionTokensHelp' },
  { path: ['context', 'account'], kind: 'choice', label: 'account', help: 'accountHelp', choices: [{ value: 'written', label: 'accountWritten' }, { value: 'events', label: 'accountEvents' }] },
  { path: ['interface', 'pack'], kind: 'text', label: 'interfacePack', help: 'interfacePackHelp', zone: false, placeholder: 'none' },
  { path: ['diagnostics', 'keepRuns'], kind: 'flag', label: 'diagnosticsKeepRuns', help: 'diagnosticsKeepRunsHelp' },
] as const

/**
 * Settings that trade depth for speed: no thinking for the helper agents, no scene preview, no verification pass, no memory look-ups by
 * characters, fewer and smaller rounds, no off-stage rounds and a closed world (nothing is made up in play). Keys are those of the form.
 */
export const FAST_PRESET: Drafts = {
  'reasoning.children': 'off', 'preview.enabled': false, 'memory.verify': false, 'memory.lookup': false, maxRounds: '2', maxCharacters: '3', 'offstage.perTurn': '0', 'authoring.enabled': false, 'reflection.auto': false,
}

export type FormField = (typeof FORM_FIELDS)[number]
export type Drafts = Record<string, string | boolean>

export const keyOf = (field: Pick<FormField, 'path'>): string => field.path.join('.')

type Node = Record<string, unknown>

function read(root: unknown, path: readonly string[]): unknown {
  return path.reduce<unknown>((node, key) => (node as Node)[key], root)
}

/** The key of the draft of one request option of the embedding provider. */
export const optionKey = (option: Pick<RequestOption, 'key'>): string => `embedding.options.${option.key}`

/** What each setting of the form starts as, and each request option the embedding provider offers. */
export function toDrafts(settings: ChatSettings, options: readonly RequestOption[] = []): Drafts {
  const fixed = FORM_FIELDS.map((field) => {
    const value = read(settings, field.path)
    return [keyOf(field), field.kind === 'flag' ? value === true : field.kind === 'percent' ? String(Math.round((value as number) * 100)) : String(value)] as const
  })
  const requested = options.map((option) => {
    const value = settings.embedding.options[option.key]
    return [optionKey(option), option.type === 'boolean' ? value === true : value === undefined ? '' : String(value)] as const
  })
  return Object.fromEntries([...fixed, ...requested])
}

/** The bounds of a field as the form shows them: percentages for a share. */
export function boundsOf(field: FormField): { min: number; max: number } {
  const spec = read(SETTINGS_SPEC, field.path) as { min?: number; max?: number }
  return field.kind === 'percent' ? { min: Math.round((spec.min ?? 0) * 100), max: Math.round((spec.max ?? 1) * 100) } : { min: spec.min ?? 0, max: spec.max ?? 0 }
}

/** Whether a draft can be saved: the keys of the values that cannot. */
export function problemsOf(drafts: Drafts, options: readonly RequestOption[] = []): Set<string> {
  const bad = new Set<string>()
  for (const option of options) {
    const draft = drafts[optionKey(option)]
    if (option.type === 'boolean' || option.type === 'string' || typeof draft !== 'string' || draft.trim() === '') continue
    const value = Number(draft)
    if (!Number.isFinite(value) || (option.type === 'integer' && !Number.isInteger(value)) || (option.min !== undefined && value < option.min) || (option.max !== undefined && value > option.max)) bad.add(optionKey(option))
  }
  for (const field of FORM_FIELDS) {
    if (field.kind === 'flag' || field.kind === 'choice') continue
    if (field.kind === 'text') {
      const draft = drafts[keyOf(field)]
      if (field.zone && typeof draft === 'string' && draft.trim() !== '' && !isTimeZone(draft.trim())) bad.add(keyOf(field))
      if (field.path[0] === 'models' && typeof draft === 'string' && draft.trim() !== '' && !MODEL_NAME.test(draft.trim())) bad.add(keyOf(field))
      if (field.path[0] === 'images' && field.path[1].endsWith('Size') && typeof draft === 'string' && sizeProblem(draft.trim()) !== undefined) bad.add(keyOf(field))
      continue
    }
    const draft = drafts[keyOf(field)]
    const value = typeof draft === 'string' && draft.trim() !== '' ? Number(draft) : Number.NaN
    const { min, max } = boundsOf(field)
    if (!Number.isFinite(value) || value < min || value > max || (field.kind === 'integer' && !Number.isInteger(value))) bad.add(keyOf(field))
  }
  return bad
}

/** The value of a request option as typed, or nothing when it is left empty (the provider's own setting then applies). */
function valueOf(option: RequestOption, draft: string | boolean | undefined): EmbeddingValue | undefined {
  if (option.type === 'boolean') return draft === true
  if (typeof draft !== 'string' || draft.trim() === '') return undefined
  return option.type === 'string' ? draft.trim() : Number(draft)
}

/** The settings with the form's values put over the ones it does not show; options it does not offer are left as they are. */
export function fromDrafts(base: ChatSettings, drafts: Drafts, options: readonly RequestOption[] = []): ChatSettings {
  const next = structuredClone(base) as unknown as Node
  const chosen: EmbeddingOptions = { ...base.embedding.options }
  for (const option of options) {
    const value = valueOf(option, drafts[optionKey(option)])
    if (value === undefined) delete chosen[option.key]
    else chosen[option.key] = value
  }
  ;(next['embedding'] as Node)['options'] = chosen
  for (const field of FORM_FIELDS) {
    const draft = drafts[keyOf(field)]
    const value = field.kind === 'flag' ? draft === true : field.kind === 'choice' ? String(draft) : field.kind === 'text' ? String(draft ?? '').trim() : field.kind === 'percent' ? Number(draft) / 100 : Number(draft)
    const parent = field.path.slice(0, -1).reduce<Node>((node, key) => node[key] as Node, next)
    parent[field.path.at(-1)!] = value
  }
  return next as unknown as ChatSettings
}
