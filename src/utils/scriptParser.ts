export interface ScreenplaySegment {
  text: string;
  isCue: boolean;
}

export interface ParsedScreenplay {
  spokenText: string;
  styleDirectives: string[];
  hasCues: boolean;
  /** If the paragraph is purely a pause/action cue with no spoken dialogue, wait this many ms. */
  pauseOnlyMs: number;
  segments: ScreenplaySegment[];
}

// Matches full-width （...）, half-width (...), and 【...】 / [...] stage directions
const CUE_REGEX = /([（(【\[][^）)\]】]{1,40}[）)\]】])/g;

interface CueMapping {
  pattern: RegExp;
  token: string;
  directive: string;
}

const CUE_MAPPINGS: CueMapping[] = [
  {
    pattern: /轻叹|叹气|叹息|微叹|长叹|叹了口气/,
    token: ' <breath> ',
    directive: 'with a soft, gentle sigh and warm emotional exhalation',
  },
  {
    pattern: /深吸|吸气|屏息|喘息|呼吸|轻喘/,
    token: ' <breath> ',
    directive: 'with a delicate, audible soft breath',
  },
  {
    pattern: /轻笑|浅笑|微笑|抿嘴笑|笑了一声|低笑|笑意|莞尔|噗嗤/,
    token: ' <laugh> ',
    directive: 'with a warm, subtle gentle smile and light soft chuckle',
  },
  {
    pattern: /惊讶|倒吸|一惊|吃惊|怔住/,
    token: ' <gasp> ',
    directive: 'with a subtle startled intake of breath',
  },
  {
    pattern: /停顿|顿了顿|顿住|沉默|静默|片刻|良久|稍停|缓了缓/,
    token: ' …… ',
    directive: 'include a natural, unhurried emotional pause and let the silence linger',
  },
  {
    pattern: /低声|轻声|耳语|小声|呢喃|喃喃|凑近|贴近耳边|压低声音|气声/,
    token: '',
    directive: 'drop into an intimate, hushed, close-mic whisper with soft breathiness',
  },
  {
    pattern: /温柔|柔声|轻柔|宠溺|温和|安抚|心疼/,
    token: '',
    directive: 'deliver with extra tenderness, soothing warmth, and affectionate gentleness',
  },
  {
    pattern: /哽咽|微颤|委屈|失落|伤感|鼻音|红了眼/,
    token: ' <breath> ',
    directive: 'with subtle vulnerable emotional tremor and delicate quiet sorrow',
  },
  {
    pattern: /缓缓|放慢|慢悠悠|一字一句|拖长/,
    token: '',
    directive: 'speak slowly and deliberately with unhurried, lingering cadence',
  },
  {
    pattern: /俏皮|调侃|打趣|轻快|含笑/,
    token: '',
    directive: 'with a playful, teasing warmth and subtle lifted inflection',
  },
];

export function hasScreenplayCues(text: string): boolean {
  CUE_REGEX.lastIndex = 0;
  return CUE_REGEX.test(text);
}

/**
 * Splits a paragraph into visual prose vs. parenthetical cue segments,
 * and transforms cues into Gemini 3.8 Flash TTS vocal bursts, pauses, and style prompts
 * without ever reading the bracketed text aloud.
 */
export function parseScreenplayParagraph(rawText: string): ParsedScreenplay {
  const segments: ScreenplaySegment[] = [];
  const styleDirectives: string[] = [];
  const spokenParts: string[] = [];
  let hasCues = false;

  let lastIndex = 0;
  CUE_REGEX.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = CUE_REGEX.exec(rawText)) !== null) {
    if (match.index > lastIndex) {
      const prose = rawText.slice(lastIndex, match.index);
      segments.push({text: prose, isCue: false});
      spokenParts.push(prose);
    }

    const fullCue = match[0];
    const innerCue = fullCue.slice(1, -1).trim();
    segments.push({text: fullCue, isCue: true});
    hasCues = true;

    let matched = false;
    for (const rule of CUE_MAPPINGS) {
      if (rule.pattern.test(innerCue)) {
        if (rule.token) spokenParts.push(rule.token);
        if (!styleDirectives.includes(rule.directive)) {
          styleDirectives.push(rule.directive);
        }
        matched = true;
      }
    }

    if (!matched && innerCue) {
      // Pass arbitrary custom emotion/action cues as performance direction only
      styleDirectives.push(`convey the emotional subtext of "${innerCue}" naturally without speaking the stage direction`);
    }

    lastIndex = match.index + fullCue.length;
  }

  if (lastIndex < rawText.length) {
    const tail = rawText.slice(lastIndex);
    segments.push({text: tail, isCue: false});
    spokenParts.push(tail);
  }

  const spokenText = spokenParts
    .join('')
    .replace(/\s{2,}/g, ' ')
    .trim();

  // Check if stripping cues left no real spoken words (only pauses / tags)
  const textWithoutTags = spokenText
    .replace(/<(breath|laugh|gasp)>/gi, '')
    .replace(/[….,。，、！？!?\s]+/g, '')
    .trim();

  const pauseOnlyMs = hasCues && textWithoutTags.length === 0 ? 900 : 0;

  return {
    spokenText,
    styleDirectives,
    hasCues,
    pauseOnlyMs,
    segments,
  };
}
