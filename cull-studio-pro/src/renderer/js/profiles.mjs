// Built-in photography profiles. Weights are relative; missing signals (e.g. eyes in a
// photo without people) drop out and the remaining weights are rescaled.
export const WEIGHT_KEYS = [
  ['subject', 'Subject sharpness'], ['eyes', 'Eye sharpness'], ['open', 'Eyes open'], ['motion', 'Motion blur'],
  ['exposure', 'Exposure'], ['expression', 'Expression (smile)'], ['composition', 'Composition'], ['similar', 'Best of similar shots']
];

export const BUILTIN_PROFILES = [
  { id: 'wedding', name: 'Weddings', builtin: true, useFaces: true, burstGap: 1.0, simWindow: 180, simThreshold: 0.86, bracket: false,
    note: 'Faces, open eyes and expressions first; keeps a little more variety from each moment.',
    weights: { subject: 16, eyes: 18, open: 20, motion: 6, exposure: 10, expression: 14, composition: 6, similar: 10 }, groupBias: 1 },
  { id: 'corporate', name: 'Corporate events', builtin: true, useFaces: true, burstGap: 1.0, simWindow: 120, simThreshold: 0.88, bracket: false,
    note: 'Speakers and guests with open eyes, clean exposure.',
    weights: { subject: 18, eyes: 14, open: 22, motion: 6, exposure: 14, expression: 10, composition: 6, similar: 10 }, groupBias: 0 },
  { id: 'portrait', name: 'Portraits', builtin: true, useFaces: true, burstGap: 1.0, simWindow: 300, simThreshold: 0.88, bracket: false,
    note: 'Eye sharpness and open eyes dominate; background blur is never penalised.',
    weights: { subject: 8, eyes: 30, open: 24, motion: 4, exposure: 10, expression: 10, composition: 6, similar: 8 }, groupBias: 0 },
  { id: 'sports', name: 'Sports', builtin: true, useFaces: true, burstGap: 0.6, simWindow: 20, simThreshold: 0.84, bracket: false,
    note: 'Subject sharpness and freezing motion; one frame per burst unless several are equally strong.',
    weights: { subject: 38, eyes: 8, open: 4, motion: 24, exposure: 10, expression: 0, composition: 6, similar: 10 }, groupBias: -1 },
  { id: 'family', name: 'Family', builtin: true, useFaces: true, burstGap: 1.0, simWindow: 180, simThreshold: 0.86, bracket: false,
    note: 'Everyone with eyes open and smiling.',
    weights: { subject: 16, eyes: 14, open: 24, motion: 6, exposure: 10, expression: 18, composition: 4, similar: 8 }, groupBias: 0 },
  { id: 'realestate', name: 'Real estate', builtin: true, useFaces: false, burstGap: 4.0, simWindow: 15, simThreshold: 0.80, bracket: true,
    note: 'Architecture sharpness and exposure; exposure brackets are grouped and kept whole for HDR merging.',
    weights: { subject: 34, eyes: 0, open: 0, motion: 10, exposure: 36, expression: 0, composition: 12, similar: 8 }, groupBias: 0 },
  { id: 'general', name: 'General', builtin: true, useFaces: true, burstGap: 1.0, simWindow: 120, simThreshold: 0.88, bracket: false,
    note: 'Balanced defaults for mixed work.',
    weights: { subject: 24, eyes: 12, open: 16, motion: 10, exposure: 14, expression: 8, composition: 6, similar: 10 }, groupBias: 0 }
];

export function allProfiles(custom = []) { return [...BUILTIN_PROFILES, ...custom]; }
export function getProfile(id, custom = []) { return allProfiles(custom).find(p => p.id === id) || BUILTIN_PROFILES[0]; }
