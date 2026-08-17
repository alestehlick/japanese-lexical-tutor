import type {
  AbilityRecord,
  CanonicalLexeme,
  PromptModality,
} from '../types'

export interface FrontPromptModel {
  modeLabel: string
  primaryText: string | null
  secondaryText: string | null
  phraseEnglish: string | null
  audioFilename: string | null
  modality: PromptModality
}

export function buildFrontPrompt(
  lexeme: CanonicalLexeme,
  ability: AbilityRecord,
): FrontPromptModel {
  if (ability.type === 'print_to_sound') {
    return {
      modeLabel: 'Print → Sound',
      primaryText: lexeme.PrintPrompt,
      secondaryText: lexeme.ContextCue || null,
      phraseEnglish: null,
      audioFilename: null,
      modality: 'visual_print',
    }
  }
  if (ability.type === 'listening_to_lexeme') {
    const phrase = ability.listeningPromptMode === 'phrase'
    return {
      modeLabel: 'Listening → Lexeme',
      primaryText: phrase ? lexeme.ListeningClozeFrame : null,
      secondaryText: null,
      phraseEnglish: null,
      audioFilename: phrase
        ? lexeme.ListeningAudioFilename
        : lexeme.WordAudioFilename,
      modality: phrase ? 'audio_phrase' : 'audio_word',
    }
  }
  return {
    modeLabel: 'Anchored Production',
    primaryText: lexeme.English,
    secondaryText: lexeme.Cue || null,
    phraseEnglish: lexeme.PhraseEnglish || null,
    audioFilename: null,
    modality: 'english_anchor',
  }
}

export function isAudioAvailable(
  filename: string | null,
  availableMedia: ReadonlySet<string>,
): boolean {
  return Boolean(filename && availableMedia.has(filename))
}
