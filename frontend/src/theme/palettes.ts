export type ThemeId = 'sage' | 'terracotta' | 'olive' | 'amber' | 'coral' | 'jade';
export type ColorMode = 'light' | 'dark';

export interface M3ETokens {
  primary: string;
  onPrimary: string;
  primaryContainer: string;
  onPrimaryContainer: string;
  secondary: string;
  onSecondary: string;
  secondaryContainer: string;
  onSecondaryContainer: string;
  tertiary: string;
  onTertiary: string;
  tertiaryContainer: string;
  onTertiaryContainer: string;
  surface: string;
  surfaceContainerLowest: string;
  surfaceContainerLow: string;
  surfaceContainer: string;
  surfaceContainerHigh: string;
  surfaceContainerHighest: string;
  onSurface: string;
  onSurfaceVariant: string;
  outline: string;
  outlineVariant: string;
  error: string;
  onError: string;
  errorContainer: string;
  onErrorContainer: string;
  bubbleSelf: string;
  onBubbleSelf: string;
  bubblePeer: string;
  onBubblePeer: string;
}

export interface M3EThemePreset {
  id: ThemeId;
  name: string;
  subtitle: string;
  swatchLight: string;
  swatchAccent: string;
  gradient: string;
  light: M3ETokens;
  dark: M3ETokens;
}

export const ADMIN_THEME_ID: ThemeId = 'sage';

/**
 * Six curated Material 3 Expressive palettes strictly avoiding blue/purple hues.
 * Every palette maintains high-contrast readability across light and dark modes.
 */
export const M3E_THEMES: Record<ThemeId, M3EThemePreset> = {
  sage: {
    id: 'sage',
    name: '森屿松绿',
    subtitle: 'Botanical Sage & Warm Linen',
    swatchLight: '#216850',
    swatchAccent: '#C35234',
    gradient: 'linear-gradient(135deg, #16523E 0%, #318767 55%, #C97754 100%)',
    light: {
      primary: '#216850',
      onPrimary: '#FFFFFF',
      primaryContainer: '#BEEFD6',
      onPrimaryContainer: '#052117',
      secondary: '#4C6357',
      onSecondary: '#FFFFFF',
      secondaryContainer: '#CFE8DA',
      onSecondaryContainer: '#0A1F16',
      tertiary: '#A84E32',
      onTertiary: '#FFFFFF',
      tertiaryContainer: '#FFDBD0',
      onTertiaryContainer: '#3B0D02',
      surface: '#F6F4EE',
      surfaceContainerLowest: '#FFFFFF',
      surfaceContainerLow: '#F0EDE5',
      surfaceContainer: '#EAE6DC',
      surfaceContainerHigh: '#E3DFD4',
      surfaceContainerHighest: '#DCD7CA',
      onSurface: '#191D1A',
      onSurfaceVariant: '#424944',
      outline: '#727973',
      outlineVariant: '#C2C8C1',
      error: '#B63B24',
      onError: '#FFFFFF',
      errorContainer: '#FFDAD2',
      onErrorContainer: '#3D0902',
      bubbleSelf: '#1F644C',
      onBubbleSelf: '#FFFFFF',
      bubblePeer: '#FFFFFF',
      onBubblePeer: '#191D1A',
    },
    dark: {
      primary: '#8BD7B6',
      onPrimary: '#003827',
      primaryContainer: '#04513B',
      onPrimaryContainer: '#A8F4D2',
      secondary: '#B3CCBF',
      onSecondary: '#1E352B',
      secondaryContainer: '#354B40',
      onSecondaryContainer: '#CFE8DA',
      tertiary: '#F7B59E',
      onTertiary: '#581E0B',
      tertiaryContainer: '#7B341D',
      onTertiaryContainer: '#FFDBD0',
      surface: '#101512',
      surfaceContainerLowest: '#0A0E0C',
      surfaceContainerLow: '#161C18',
      surfaceContainer: '#1B221E',
      surfaceContainerHigh: '#242C27',
      surfaceContainerHighest: '#2F3832',
      onSurface: '#E2E6E0',
      onSurfaceVariant: '#BFC8C1',
      outline: '#89938C',
      outlineVariant: '#3F4942',
      error: '#FFB4A3',
      onError: '#651305',
      errorContainer: '#8E2311',
      onErrorContainer: '#FFDAD2',
      bubbleSelf: '#1E5B45',
      onBubbleSelf: '#E9FFF3',
      bubblePeer: '#212A24',
      onBubblePeer: '#E2E6E0',
    },
  },

  terracotta: {
    id: 'terracotta',
    name: '琥珀陶红',
    subtitle: 'Burnt Terracotta & Warm Cream',
    swatchLight: '#A8472A',
    swatchAccent: '#695E2F',
    gradient: 'linear-gradient(135deg, #8F3219 0%, #CC6341 55%, #E0B96B 100%)',
    light: {
      primary: '#A8472A',
      onPrimary: '#FFFFFF',
      primaryContainer: '#FFDBD0',
      onPrimaryContainer: '#3C0C00',
      secondary: '#74584D',
      onSecondary: '#FFFFFF',
      secondaryContainer: '#FFDDD1',
      onSecondaryContainer: '#2A1710',
      tertiary: '#695E2F',
      onTertiary: '#FFFFFF',
      tertiaryContainer: '#F2E3A7',
      onTertiaryContainer: '#211B00',
      surface: '#FAF5F0',
      surfaceContainerLowest: '#FFFFFF',
      surfaceContainerLow: '#F4EDE6',
      surfaceContainer: '#EEE5DC',
      surfaceContainerHigh: '#E7DDD3',
      surfaceContainerHighest: '#E0D5C9',
      onSurface: '#221A17',
      onSurfaceVariant: '#52443E',
      outline: '#84736C',
      outlineVariant: '#D6C3BA',
      error: '#BA1A1A',
      onError: '#FFFFFF',
      errorContainer: '#FFDAD6',
      onErrorContainer: '#410002',
      bubbleSelf: '#9E4024',
      onBubbleSelf: '#FFFFFF',
      bubblePeer: '#FFFFFF',
      onBubblePeer: '#221A17',
    },
    dark: {
      primary: '#FFB59E',
      onPrimary: '#5D1A06',
      primaryContainer: '#842F16',
      onPrimaryContainer: '#FFDBD0',
      secondary: '#E4BFB2',
      onSecondary: '#422B22',
      secondaryContainer: '#5A4137',
      onSecondaryContainer: '#FFDDD1',
      tertiary: '#D5C78D',
      onTertiary: '#393006',
      tertiaryContainer: '#50471A',
      onTertiaryContainer: '#F2E3A7',
      surface: '#171210',
      surfaceContainerLowest: '#110D0B',
      surfaceContainerLow: '#1F1916',
      surfaceContainer: '#251E1B',
      surfaceContainerHigh: '#2F2723',
      surfaceContainerHighest: '#3A312D',
      onSurface: '#EFE1DA',
      onSurfaceVariant: '#D4C2B9',
      outline: '#9C8B83',
      outlineVariant: '#51433D',
      error: '#FFB4AB',
      onError: '#690005',
      errorContainer: '#93000A',
      onErrorContainer: '#FFDAD6',
      bubbleSelf: '#7F2E16',
      onBubbleSelf: '#FFF1EC',
      bubblePeer: '#2A221E',
      onBubblePeer: '#EFE1DA',
    },
  },

  olive: {
    id: 'olive',
    name: '青瓷橄榄',
    subtitle: 'Celadon Olive & Mineral Stone',
    swatchLight: '#4F662B',
    swatchAccent: '#9A5B2A',
    gradient: 'linear-gradient(135deg, #3A4F1C 0%, #6D8B3E 55%, #C58A4A 100%)',
    light: {
      primary: '#4F662B',
      onPrimary: '#FFFFFF',
      primaryContainer: '#D2ECA2',
      onPrimaryContainer: '#132000',
      secondary: '#596248',
      onSecondary: '#FFFFFF',
      secondaryContainer: '#DDE7C6',
      onSecondaryContainer: '#161E0A',
      tertiary: '#965629',
      onTertiary: '#FFFFFF',
      tertiaryContainer: '#FFDBC7',
      onTertiaryContainer: '#331200',
      surface: '#F6F5EE',
      surfaceContainerLowest: '#FFFFFF',
      surfaceContainerLow: '#F0EFE6',
      surfaceContainer: '#E9E8DD',
      surfaceContainerHigh: '#E2E1D5',
      surfaceContainerHighest: '#DBDACC',
      onSurface: '#1B1D16',
      onSurfaceVariant: '#46483D',
      outline: '#76786B',
      outlineVariant: '#C6C7B7',
      error: '#B53B24',
      onError: '#FFFFFF',
      errorContainer: '#FFDAD2',
      onErrorContainer: '#3D0902',
      bubbleSelf: '#4B6127',
      onBubbleSelf: '#FFFFFF',
      bubblePeer: '#FFFFFF',
      onBubblePeer: '#1B1D16',
    },
    dark: {
      primary: '#B7D088',
      onPrimary: '#243602',
      primaryContainer: '#394D16',
      onPrimaryContainer: '#D2ECA2',
      secondary: '#C1CBAB',
      onSecondary: '#2B331D',
      secondaryContainer: '#414A32',
      onSecondaryContainer: '#DDE7C6',
      tertiary: '#F7BA93',
      onTertiary: '#512304',
      tertiaryContainer: '#733D16',
      onTertiaryContainer: '#FFDBC7',
      surface: '#12140F',
      surfaceContainerLowest: '#0D0F0A',
      surfaceContainerLow: '#191C15',
      surfaceContainer: '#1F221A',
      surfaceContainerHigh: '#292C23',
      surfaceContainerHighest: '#33372C',
      onSurface: '#E3E4D8',
      onSurfaceVariant: '#C5C7B8',
      outline: '#8E9182',
      outlineVariant: '#44483C',
      error: '#FFB4A3',
      onError: '#651305',
      errorContainer: '#8E2311',
      onErrorContainer: '#FFDAD2',
      bubbleSelf: '#3B5018',
      onBubbleSelf: '#F0FBD8',
      bubblePeer: '#252820',
      onBubblePeer: '#E3E4D8',
    },
  },

  amber: {
    id: 'amber',
    name: '焦糖暖铜',
    subtitle: 'Ochre Amber & Sand Ivory',
    swatchLight: '#8E5610',
    swatchAccent: '#486647',
    gradient: 'linear-gradient(135deg, #744108 0%, #BA7728 55%, #6F9169 100%)',
    light: {
      primary: '#8E5610',
      onPrimary: '#FFFFFF',
      primaryContainer: '#FFDCBA',
      onPrimaryContainer: '#2E1600',
      secondary: '#725A42',
      onSecondary: '#FFFFFF',
      secondaryContainer: '#FEDDBE',
      onSecondaryContainer: '#291806',
      tertiary: '#486647',
      onTertiary: '#FFFFFF',
      tertiaryContainer: '#CAECC6',
      onTertiaryContainer: '#062109',
      surface: '#FAF5EE',
      surfaceContainerLowest: '#FFFFFF',
      surfaceContainerLow: '#F4EEE4',
      surfaceContainer: '#EDE6DA',
      surfaceContainerHigh: '#E6DEC9',
      surfaceContainerHighest: '#DFD6C2',
      onSurface: '#211B13',
      onSurfaceVariant: '#504538',
      outline: '#827465',
      outlineVariant: '#D4C4B2',
      error: '#B53B24',
      onError: '#FFFFFF',
      errorContainer: '#FFDAD2',
      onErrorContainer: '#3D0902',
      bubbleSelf: '#86500D',
      onBubbleSelf: '#FFFFFF',
      bubblePeer: '#FFFFFF',
      onBubblePeer: '#211B13',
    },
    dark: {
      primary: '#F9BD74',
      onPrimary: '#4C2900',
      primaryContainer: '#6D3E00',
      onPrimaryContainer: '#FFDCBA',
      secondary: '#E1C1A3',
      onSecondary: '#402D18',
      secondaryContainer: '#58432C',
      onSecondaryContainer: '#FEDDBE',
      tertiary: '#AED0AA',
      onTertiary: '#1B371C',
      tertiaryContainer: '#314E31',
      onTertiaryContainer: '#CAECC6',
      surface: '#16120D',
      surfaceContainerLowest: '#110D09',
      surfaceContainerLow: '#1E1913',
      surfaceContainer: '#241F18',
      surfaceContainerHigh: '#2E2820',
      surfaceContainerHighest: '#393229',
      onSurface: '#EFE3D6',
      onSurfaceVariant: '#D2C3B2',
      outline: '#9A8D7D',
      outlineVariant: '#4F4437',
      error: '#FFB4A3',
      onError: '#651305',
      errorContainer: '#8E2311',
      onErrorContainer: '#FFDAD2',
      bubbleSelf: '#6B3D04',
      onBubbleSelf: '#FFF3E4',
      bubblePeer: '#29231B',
      onBubblePeer: '#EFE3D6',
    },
  },

  coral: {
    id: 'coral',
    name: '绯樱赤陶',
    subtitle: 'Warm Clay Rose & Alabaster',
    swatchLight: '#A23E48',
    swatchAccent: '#7C5832',
    gradient: 'linear-gradient(135deg, #842834 0%, #C75D67 55%, #D29A63 100%)',
    light: {
      primary: '#A23E48',
      onPrimary: '#FFFFFF',
      primaryContainer: '#FFD9DC',
      onPrimaryContainer: '#40000D',
      secondary: '#765659',
      onSecondary: '#FFFFFF',
      secondaryContainer: '#FFD9DC',
      onSecondaryContainer: '#2C1517',
      tertiary: '#7C5832',
      onTertiary: '#FFFFFF',
      tertiaryContainer: '#FFDCBC',
      onTertiaryContainer: '#2D1600',
      surface: '#FAF4F2',
      surfaceContainerLowest: '#FFFFFF',
      surfaceContainerLow: '#F5ECEA',
      surfaceContainer: '#EFE5E2',
      surfaceContainerHigh: '#E8DDD9',
      surfaceContainerHighest: '#E1D5D1',
      onSurface: '#22191A',
      onSurfaceVariant: '#524344',
      outline: '#847374',
      outlineVariant: '#D7C2C3',
      error: '#BA1A1A',
      onError: '#FFFFFF',
      errorContainer: '#FFDAD6',
      onErrorContainer: '#410002',
      bubbleSelf: '#9A3842',
      onBubbleSelf: '#FFFFFF',
      bubblePeer: '#FFFFFF',
      onBubblePeer: '#22191A',
    },
    dark: {
      primary: '#FFB2B9',
      onPrimary: '#630E1D',
      primaryContainer: '#832632',
      onPrimaryContainer: '#FFD9DC',
      secondary: '#E6BDBF',
      onSecondary: '#44292C',
      secondaryContainer: '#5C3F42',
      onSecondaryContainer: '#FFD9DC',
      tertiary: '#EEBF90',
      onTertiary: '#472A08',
      tertiaryContainer: '#61401D',
      onTertiaryContainer: '#FFDCBC',
      surface: '#171112',
      surfaceContainerLowest: '#110C0D',
      surfaceContainerLow: '#201819',
      surfaceContainer: '#261E1F',
      surfaceContainerHigh: '#302728',
      surfaceContainerHighest: '#3B3133',
      onSurface: '#F0DFE0',
      onSurfaceVariant: '#D6C2C3',
      outline: '#9E8C8E',
      outlineVariant: '#514244',
      error: '#FFB4AB',
      onError: '#690005',
      errorContainer: '#93000A',
      onErrorContainer: '#FFDAD6',
      bubbleSelf: '#7D2430',
      onBubbleSelf: '#FFF0F1',
      bubblePeer: '#2B2223',
      onBubblePeer: '#F0DFE0',
    },
  },

  jade: {
    id: 'jade',
    name: '苍翠竹影',
    subtitle: 'Bamboo Jade & Mist Parchment',
    swatchLight: '#176B5C',
    swatchAccent: '#8E5835',
    gradient: 'linear-gradient(135deg, #0E5448 0%, #2B8D7B 55%, #C48B5F 100%)',
    light: {
      primary: '#176B5C',
      onPrimary: '#FFFFFF',
      primaryContainer: '#B4F0E0',
      onPrimaryContainer: '#00201A',
      secondary: '#49635D',
      onSecondary: '#FFFFFF',
      secondaryContainer: '#CCE8E0',
      onSecondaryContainer: '#06201B',
      tertiary: '#8E5835',
      onTertiary: '#FFFFFF',
      tertiaryContainer: '#FFDBC7',
      onTertiaryContainer: '#331200',
      surface: '#F4F6F1',
      surfaceContainerLowest: '#FFFFFF',
      surfaceContainerLow: '#EDF0EA',
      surfaceContainer: '#E6EAE2',
      surfaceContainerHigh: '#DFE4DB',
      surfaceContainerHighest: '#D8DDD4',
      onSurface: '#181D1B',
      onSurfaceVariant: '#404946',
      outline: '#707976',
      outlineVariant: '#C0C9C4',
      error: '#B53B24',
      onError: '#FFFFFF',
      errorContainer: '#FFDAD2',
      onErrorContainer: '#3D0902',
      bubbleSelf: '#146557',
      onBubbleSelf: '#FFFFFF',
      bubblePeer: '#FFFFFF',
      onBubblePeer: '#181D1B',
    },
    dark: {
      primary: '#8AD6C4',
      onPrimary: '#00382F',
      primaryContainer: '#005145',
      onPrimaryContainer: '#A8F2E0',
      secondary: '#B0CCC5',
      onSecondary: '#1B3530',
      secondaryContainer: '#324B46',
      onSecondaryContainer: '#CCE8E0',
      tertiary: '#F2BC9A',
      onTertiary: '#502409',
      tertiaryContainer: '#713F1F',
      onTertiaryContainer: '#FFDBC7',
      surface: '#0F1513',
      surfaceContainerLowest: '#0A0F0E',
      surfaceContainerLow: '#151C1A',
      surfaceContainer: '#1A2220',
      surfaceContainerHigh: '#232C2A',
      surfaceContainerHighest: '#2D3735',
      onSurface: '#DFE5E2',
      onSurfaceVariant: '#BFC9C5',
      outline: '#89938F',
      outlineVariant: '#3E4946',
      error: '#FFB4A3',
      onError: '#651305',
      errorContainer: '#8E2311',
      onErrorContainer: '#FFDAD2',
      bubbleSelf: '#0F5448',
      onBubbleSelf: '#E8FFF9',
      bubblePeer: '#1F2926',
      onBubblePeer: '#DFE5E2',
    },
  },
};

export const THEME_LIST: M3EThemePreset[] = Object.values(M3E_THEMES);

export function isValidThemeId(val: string | undefined | null): val is ThemeId {
  return !!val && Object.prototype.hasOwnProperty.call(M3E_THEMES, val);
}

export function pickRandomChatTheme(): ThemeId {
  const keys = Object.keys(M3E_THEMES) as ThemeId[];
  const buf = new Uint32Array(1);
  globalThis.crypto.getRandomValues(buf);
  return keys[buf[0] % keys.length];
}

export function applyThemeToDocument(themeId: ThemeId, mode: ColorMode): void {
  const preset = M3E_THEMES[themeId] ?? M3E_THEMES.sage;
  const tokens = preset[mode];
  const root = document.documentElement;
  root.dataset.theme = themeId;
  root.dataset.mode = mode;

  const mapping: Record<keyof M3ETokens, string> = {
    primary: '--md-primary',
    onPrimary: '--md-on-primary',
    primaryContainer: '--md-primary-container',
    onPrimaryContainer: '--md-on-primary-container',
    secondary: '--md-secondary',
    onSecondary: '--md-on-secondary',
    secondaryContainer: '--md-secondary-container',
    onSecondaryContainer: '--md-on-secondary-container',
    tertiary: '--md-tertiary',
    onTertiary: '--md-on-tertiary',
    tertiaryContainer: '--md-tertiary-container',
    onTertiaryContainer: '--md-on-tertiary-container',
    surface: '--md-surface',
    surfaceContainerLowest: '--md-surface-lowest',
    surfaceContainerLow: '--md-surface-low',
    surfaceContainer: '--md-surface-container',
    surfaceContainerHigh: '--md-surface-high',
    surfaceContainerHighest: '--md-surface-highest',
    onSurface: '--md-on-surface',
    onSurfaceVariant: '--md-on-surface-variant',
    outline: '--md-outline',
    outlineVariant: '--md-outline-variant',
    error: '--md-error',
    onError: '--md-on-error',
    errorContainer: '--md-error-container',
    onErrorContainer: '--md-on-error-container',
    bubbleSelf: '--md-bubble-self',
    onBubbleSelf: '--md-on-bubble-self',
    bubblePeer: '--md-bubble-peer',
    onBubblePeer: '--md-on-bubble-peer',
  };

  for (const [key, cssVar] of Object.entries(mapping) as Array<[keyof M3ETokens, string]>) {
    root.style.setProperty(cssVar, tokens[key]);
  }

  // Sync browser mobile theme bar color with current surface.
  let meta = document.querySelector('meta[name="theme-color"]:not([media])') as HTMLMetaElement | null;
  if (!meta) {
    meta = document.createElement('meta');
    meta.name = 'theme-color';
    document.head.appendChild(meta);
  }
  meta.content = tokens.surface;
}
