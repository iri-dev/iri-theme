// Builds the JetBrains version of iri theme from the VS Code theme in ../themes.
//
//   node jetbrains/build.mjs
//
// Writes the plugin files to jetbrains/plugin and packs them into jetbrains/iri-theme-<version>.jar.
// Every colour comes from the VS Code theme, so change colours there and run this again.

import { readFileSync, writeFileSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync, crc32 } from 'node:zlib';

const VERSION = '1.0.0';
const CHANGE_NOTES = '<p>First JetBrains release, ported from iri theme for VS Code.</p>';
const PLUGIN_ID = 'io.github.iri-dev.iri-theme';
const THEME_ID = 'd4ffc431-9e3d-4d80-9e4f-c210f73a4a2a'; // never change this, IDEs remember the theme by it
const NAME = 'iri theme';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const pluginDir = join(here, 'plugin');
const vs = JSON.parse(readFileSync(join(root, 'themes', 'iri-theme-color-theme.json'), 'utf8'));

// Lookups into the VS Code theme. They throw on a missing name so a rename there can't slip through.
function c(key) {
  const v = vs.colors[key];
  if (!v) throw new Error(`The VS Code theme has no colour called ${key}`);
  return v.toUpperCase();
}
function rule(name) {
  const r = vs.tokenColors.find(r => r.name === name);
  if (!r) throw new Error(`The VS Code theme has no token rule called ${name}`);
  return r.settings;
}
function semantic(key) {
  const v = vs.semanticTokenColors[key];
  if (!v) throw new Error(`The VS Code theme has no semantic colour for ${key}`);
  return typeof v === 'string' ? { foreground: v } : { foreground: v.foreground, fontStyle: v.italic ? 'italic' : '' };
}

// ---------------------------------------------------------------------------------------------
// Colour helpers

const rgba = h => {
  const s = h.replace('#', '');
  return [0, 2, 4, 6].map(i => (i < s.length ? parseInt(s.slice(i, i + 2), 16) : 255));
};
const toHex = rgb => '#' + rgb.map(v => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('').toUpperCase();
const alpha = (h, a) => h.slice(0, 7) + a;

// Flattens a see-through colour onto a background. Editor schemes can't do transparency.
function over(fg, bg) {
  const [r, g, b, a] = rgba(fg);
  const [R, G, B] = rgba(bg);
  const t = a / 255;
  return toHex([R + (r - R) * t, G + (g - G) * t, B + (b - B) * t]);
}

// OKLCH, used to move JetBrains' own grey and blue ramps onto iri's violet greys and roses.
const toLinear = v => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
const fromLinear = v => 255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.max(v, 0) ** (1 / 2.4) - 0.055);
function toOklch(h) {
  const [r, g, b] = rgba(h).slice(0, 3).map(toLinear);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return [L, Math.hypot(A, B), ((Math.atan2(B, A) * 180) / Math.PI + 360) % 360];
}
function fromOklch(L, C, hue) {
  for (;; C *= 0.95) {
    const a = C * Math.cos((hue * Math.PI) / 180);
    const b = C * Math.sin((hue * Math.PI) / 180);
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    const rgb = [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ];
    if (C < 1e-4 || rgb.every(v => v > -1e-4 && v < 1.0001)) return toHex(rgb.map(fromLinear));
  }
}
function lerp(points, x) {
  for (let i = 1; i < points.length; i++) {
    const [x0, y0] = points[i - 1];
    const [x1, y1] = points[i];
    if (x <= x1) return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
  }
  return points.at(-1)[1];
}

// iri's darkest greys sit a bit lower than JetBrains' and carry a violet tint that fades at both ends.
const LIGHTNESS = [[0, 0], [0.218, 0.191], [0.276, 0.263], [0.329, 0.31], [0.565, 0.565], [0.867, 0.865], [0.979, 0.958], [1, 0.97]];
const CHROMA = [[0, 0], [0.17, 0.03], [0.26, 0.055], [0.6, 0.06], [0.72, 0.048], [0.87, 0.042], [0.96, 0.025], [1, 0.01]];
const VIOLET_HUE = 306;
const ROSE_HUE = 340;
const violetGrey = h => {
  const L = lerp(LIGHTNESS, toOklch(h)[0]);
  return fromOklch(L, lerp(CHROMA, L), VIOLET_HUE);
};
const rose = h => {
  const [L, C] = toOklch(h);
  return fromOklch(lerp(LIGHTNESS, L), C * 1.15, ROSE_HUE);
};

// The ramps Islands Dark and its parent New UI Dark build everything from.
const GREY_RAMPS = {
  'gray-10': '#191A1C', 'gray-20': '#212326', 'gray-30': '#26282C', 'gray-40': '#33353B', 'gray-50': '#40434A',
  'gray-60': '#4C4F56', 'gray-70': '#5F6269', 'gray-80': '#73767C', 'gray-90': '#8B8E94', 'gray-100': '#9FA2A8',
  'gray-110': '#B5B7BD', 'gray-120': '#C3C5CB', 'gray-130': '#D1D3D9', 'gray-140': '#DDDFE4', 'gray-150': '#E9EAEE',
  'gray-160': '#F7F8F9',
  Gray1: '#1E1F22', Gray2: '#2B2D30', Gray3: '#393B40', Gray4: '#43454A', Gray5: '#4E5157', Gray6: '#5A5D63',
  Gray7: '#6F737A', Gray8: '#868A91', Gray9: '#9DA0A8', Gray10: '#B4B8BF', Gray11: '#CED0D6', Gray12: '#DFE1E5',
  Gray13: '#F0F1F2', Gray14: '#FFFFFF',
};
const BLUE_RAMPS = {
  'blue-10': '#131A28', 'blue-20': '#182337', 'blue-30': '#1B283F', 'blue-40': '#233558', 'blue-50': '#2A4371',
  'blue-60': '#2E4D89', 'blue-70': '#2F5EB9', 'blue-80': '#3871E1', 'blue-90': '#538AF9', 'blue-100': '#71A1FE',
  'blue-110': '#92B7FF', 'blue-120': '#A7C5FF', 'blue-130': '#BDD3FF', 'blue-140': '#D0DFFE', 'blue-150': '#E3EBFE',
  'blue-160': '#F7F8FF',
  Blue1: '#25324D', Blue2: '#2E436E', Blue3: '#35538F', Blue4: '#375FAD', Blue5: '#366ACE', Blue6: '#3574F0',
  Blue7: '#467FF2', Blue8: '#548AF7', Blue9: '#6B9BFA', Blue10: '#83ACFC', Blue11: '#99BBFF', Blue12: '#B5CEFF',
  Blue13: '#D1E0FF',
};

// ---------------------------------------------------------------------------------------------
// The iri palette, named by where it shows up

const editorBg = c('editor.background'); //              #100C19 the editor
const panel = c('sideBar.background'); //                #171021 tool windows and dialogs
const frame = c('list.hoverBackground'); //              #2B1D3B the window around the islands, lighter as JetBrains asks
const raised = c('sideBarSectionHeader.background'); //  #241A33 inputs, hovers, tooltips
const popup = c('menu.background'); //                   #21172D menus and popups
const line = c('widget.border'); //                      #382847 borders and separators
const pink = c('focusBorder'); //                        #FF59CB the accent
const roseLine = c('menu.border'); //                    #BD629C rose borders on menus and the selected tab
const text = c('foreground'); //                         #F5EDFF
const muted = c('activityBar.inactiveForeground'); //    #826B94
const red = c('editorError.foreground');
const yellow = c('editorWarning.foreground');
const cyan = c('editorInfo.foreground');
const violet = c('editorHint.foreground');
const green = c('gitDecoration.addedResourceForeground');
const blue = c('gitDecoration.modifiedResourceForeground');
const peach = rule('Strings').foreground.toUpperCase();
const clear = '#00000000';

// ---------------------------------------------------------------------------------------------
// UI theme

// Islands Dark names its colours by role (tool-window-bg, selection-bg-active, ...) and points its
// UI keys at those names. A child theme can redefine the names, so most of the work happens here.
const roles = {
  'text-default': c('sideBar.foreground'),
  'text-muted': c('descriptionForeground'),
  'text-secondary': muted,
  'text-disabled': c('editorLineNumber.foreground'),
  'text-over-accent': c('button.foreground'),
  'text-link': c('textLink.foreground'),
  'text-error': c('errorForeground'),
  'text-warning': yellow,
  'text-success': green,
  'editor-text': c('editor.foreground'),

  'layer-0-bg': panel,
  'layer-0-border': line,
  'layer-0-bg-inline': c('notifications.background'),
  'layer-0-border-inline': line,
  'layer-1-bg': popup,
  'layer-1-border': line,
  'layer-1-bg-inline': raised,
  'layer-1-border-inline': line,
  'layer-2-bg': raised,
  'layer-2-bg-inline': frame,
  'layer-2-border': line,
  'layer-2-border-inline': c('input.border'),

  'editor-bg': editorBg,
  'editor-bg-inline': panel,
  'editor-border': line,
  'editor-border-inline': line,
  'editor-border-alt': line,
  'tool-window-bg': panel,
  'tool-window-bg-inline': raised,
  'tool-window-border': line,
  'tool-window-border-inline': line,
  'main-window-bg': frame,
  'main-window-border': line,
  'dialog-bg': panel,
  'dialog-bg-inline': raised,
  'dialog-border': line,
  'popup-bg': popup,
  'popup-bg-inline': popup,
  'popup-border': line,
  'popup-border-inline': line,

  'accent-brand-bg': pink,
  'accent-brand-border': pink,
  'accent-brand-bg-secondary': c('menu.selectionBackground'),
  'accent-brand-border-secondary': roseLine,
  'accent-error-bg': c('statusBarItem.errorBackground'),
  'accent-error-border': c('inputValidation.errorBorder'),
  'accent-error-bg-secondary': c('inputValidation.errorBackground'),
  'accent-error-border-secondary': c('inputValidation.errorBorder'),
  'accent-warning-bg': c('statusBarItem.warningBackground'),
  'accent-warning-border': c('inputValidation.warningBorder'),
  'accent-warning-bg-secondary': c('inputValidation.warningBackground'),
  'accent-warning-border-secondary': c('inputValidation.warningBorder'),
  'accent-success-bg': green,
  'accent-success-border': green,
  'accent-success-bg-secondary': over(c('diffEditor.insertedTextBackground'), panel),
  'accent-success-border-secondary': green,
  'accent-neutral-bg': muted,
  'accent-ai-bg': c('list.activeSelectionBackground'),
  'accent-ai-border': c('checkbox.border'),

  'control-bg': c('input.background'),
  'control-bg-disabled': panel,
  'control-bg-raised': c('dropdown.background'),
  'control-border': c('input.border'),
  'control-border-disabled': line,
  'control-border-raised': c('commandCenter.border'),

  'toolbar-bg-hovered': c('toolbar.hoverBackground'),
  'toolbar-bg-pressed': c('toolbar.activeBackground'),
  'toolbar-border': line,
  'toolbar-selected-bg': c('inputOption.activeBackground'),
  'toolbar-selected-bg-hovered': c('menu.selectionBackground'),
  'toolbar-selected-bg-active': pink,

  'feedback-bg': raised,
  'feedback-border': line,
  'feedback-bg-inline': panel,

  'selection-bg-active': c('list.activeSelectionBackground'),
  'selection-bg-active-muted': c('list.inactiveSelectionBackground'),
  'selection-bg-inactive': c('list.inactiveSelectionBackground'),
  'selection-bg-hovered': c('list.hoverBackground'),

  'tab-selected-bg-active': c('tab.activeBackground'),
  'tab-selected-bg-inactive': c('list.inactiveSelectionBackground'),
  'tab-selected-border-active': roseLine,
  'tab-selected-border-inactive': c('tab.unfocusedActiveBorder'),
  'tab-bg-hovered': c('tab.hoverBackground'),

  'got-it-bg': c('statusBarItem.prominentBackground'),
  'got-it-border': roseLine,
  'got-it-text-link': c('activityBar.foreground'),
  'got-it-shortcut-bg': c('menu.selectionBackground'),
  'got-it-contrast-button-bg': c('menu.selectionBackground'),

  'toggle-on-bg': pink,
  'toggle-on-border': pink,
  'toggle-focus-border': pink,
  'toggle-off-bg': c('button.secondaryBackground'),
  'toggle-on-notch': c('button.foreground'),
  'toggle-off-notch': c('sideBar.foreground'),
  'toggle-on-disabled-border': line,
  'toggle-off-disabled-border': line,
  'toggle-on-disabled-notch': c('editorLineNumber.foreground'),
  'toggle-off-disabled-notch': c('editorLineNumber.foreground'),

  'editor-floating-toolbar-bg': raised,
  'popup-completion-match-text': c('editorSuggestWidget.highlightForeground'),
  'presentation-assistant-bg': c('statusBarItem.prominentBackground'),
  'search-match-bg': pink,
  'tree-indent-guide-border': c('editorIndentGuide.background1'),
  'tab-file-color-mask-bg': alpha(editorBg, '80'),
  'icon-default-stroke': c('icon.foreground'),
  'icon-disabled': c('editorLineNumber.foreground'),
};

const colours = {};
for (const [name, value] of Object.entries(GREY_RAMPS)) colours[name] = violetGrey(value);
for (const [name, value] of Object.entries(BLUE_RAMPS)) colours[name] = rose(value);
Object.assign(colours, roles);

// Keys set directly: iri's own touches, and places where the parents use fixed greys and blues.
const scrollbar = {};
for (const kind of ['', 'Transparent', 'Mac', 'Mac.Transparent']) {
  const p = kind ? `ScrollBar.${kind}` : 'ScrollBar';
  Object.assign(scrollbar, {
    [`${p}.thumbColor`]: c('scrollbarSlider.background'),
    [`${p}.thumbBorderColor`]: c('scrollbarSlider.background'),
    [`${p}.hoverThumbColor`]: c('scrollbarSlider.hoverBackground'),
    [`${p}.hoverThumbBorderColor`]: c('scrollbarSlider.hoverBackground'),
    [`${p}.trackColor`]: clear,
    [`${p}.hoverTrackColor`]: clear,
  });
}

// Every project gets one of nine colours, shown as a glow at the left of the title bar and on the
// project's letter badge. JetBrains' own nine run from orange to teal; these come from iri's syntax
// colours instead. The glow is the colour at 30% over the window frame, so it stays violet-ish
// whatever the project gets. The badge letters are white, so the badges sit at a middle lightness.
const PROJECT_COLOURS = [
  [red, peach], [yellow, peach], [green, yellow], [cyan, blue], [blue, violet],
  [pink, violet], [violet, pink], [cyan, green], [green, cyan],
];
const hueOf = h => toOklch(h)[2];
const projectColours = {};
PROJECT_COLOURS.forEach(([start, end], i) => {
  const p = `RecentProject.Color${i + 1}`;
  projectColours[`${p}.MainToolbarGradientStart`] = over(alpha(start, '4D'), frame);
  projectColours[`${p}.Avatar.Start`] = fromOklch(0.64, 0.13, hueOf(start));
  projectColours[`${p}.Avatar.End`] = fromOklch(0.64, 0.13, hueOf(end));
});

const ui = {
  '*': {
    selectionForeground: c('list.activeSelectionForeground'),
    selectionInactiveForeground: c('list.inactiveSelectionForeground'),
    selectionBackgroundInactive: c('list.inactiveSelectionBackground'),
    selectionForegroundInactive: c('list.inactiveSelectionForeground'),
    caretForeground: c('editorCursor.foreground'),
  },
  'Label.selectedForeground': text,
  'TitledBorder.titleColor': c('sideBar.foreground'),
  'Hyperlink.linkColor': c('textLink.foreground'),
  'MenuItem.acceleratorSelectionForeground': c('menu.selectionForeground'),
  'ComboBox.ArrowButton.iconColor': c('icon.foreground'),
  'ComboBox.ArrowButton.disabledIconColor': c('editorLineNumber.foreground'),
  'TabbedPane.disabledUnderlineColor': muted,
  'StatusBar.LightEditBackground': popup,
  'MainWindow.FullScreeControl.Background': line,
  'PresentationAssistant.Pale.PopupBackground': popup,
  'PresentationAssistant.Pale.Popup.border': line,
  'PresentationAssistant.Pale.keymapLabel': c('descriptionForeground'),
  'CombinedDiff.BlockBorder.selectedActiveColor': roseLine,
  'CombinedDiff.BlockBorder.selectedInactiveColor': line,
  'WelcomeScreen.Projects.actions.selectionBorderColor': pink,
  'DragAndDrop.areaBorderColor': pink,
  'DragAndDrop.areaForeground': text,

  'MainWindow.background': frame,
  'MainWindow.Tab.background': popup,
  'MainToolbar.borderColor': clear,
  'StatusBar.borderColor': clear,
  'ToolWindow.Stripe.borderColor': clear,
  'Island.borderColor': panel,

  'ToolWindow.background': panel,
  'ToolWindow.Header.background': panel,
  'ToolWindow.Header.inactiveBackground': panel,
  'ToolWindow.HeaderTab.underlineColor': c('panelTitle.activeBorder'),
  'ToolWindow.HeaderTab.underlinedTabBackground': c('tab.activeBackground'),
  'ToolWindow.HeaderTab.underlinedTabInactiveBackground': c('list.inactiveSelectionBackground'),
  'ToolWindow.HeaderTab.selectedInactiveBackground': c('list.inactiveSelectionBackground'),
  'ToolWindow.HeaderTab.hoverBackground': c('tab.hoverBackground'),
  'ToolWindow.Button.selectedBackground': c('menu.selectionBackground'),
  'ToolWindow.Button.selectedForeground': c('activityBar.foreground'),
  'ToolWindow.Button.hoverBackground': c('toolbar.hoverBackground'),
  'ToolWindow.Button.DragAndDrop.buttonDropBackground': alpha(pink, '80'),
  'ToolWindow.DragAndDrop.areaBackground': alpha(pink, '4D'),
  'ToolWindow.DragAndDrop.hintBackground': alpha(pink, '1A'),

  'EditorTabs.background': editorBg,
  'EditorTabs.underlinedTabBackground': c('tab.activeBackground'),
  'EditorTabs.inactiveUnderlinedTabBackground': c('list.inactiveSelectionBackground'),
  'EditorTabs.underlinedBorderColor': roseLine,
  'EditorTabs.inactiveUnderlinedTabBorderColor': c('tab.unfocusedActiveBorder'),
  'EditorTabs.underlineColor': c('tab.activeBorder'),
  'EditorTabs.hoverBackground': c('tab.hoverBackground'),
  'EditorTabs.selectedForeground': c('tab.activeForeground'),

  'ActionButton.hoverBorderColor': c('toolbar.hoverOutline'),
  'ActionButton.pressedBackground': c('toolbar.activeBackground'),
  'ActionButton.pressedBorderColor': c('toolbar.hoverOutline'),

  'Button.foreground': c('button.secondaryForeground'),
  'Button.startBackground': c('button.secondaryBackground'),
  'Button.endBackground': c('button.secondaryBackground'),
  'Button.startBorderColor': c('button.secondaryHoverBackground'),
  'Button.endBorderColor': c('button.secondaryHoverBackground'),
  'Button.focusedBorderColor': pink,
  'Button.default.foreground': c('button.foreground'),
  'Button.default.startBackground': c('button.background'),
  'Button.default.endBackground': c('button.background'),
  'Button.default.startBorderColor': c('button.background'),
  'Button.default.endBorderColor': c('button.background'),
  'Button.default.focusColor': c('activityBar.foreground'),
  'Button.default.focusedBorderColor': c('activityBar.foreground'),

  'Component.focusColor': pink,
  'Component.focusedBorderColor': pink,
  'Component.borderColor': c('input.border'),
  'Component.errorFocusColor': c('inputValidation.errorBorder'),
  'Component.warningFocusColor': c('inputValidation.warningBorder'),
  'TextField.background': c('input.background'),
  'PasswordField.background': c('input.background'),
  'ComboBox.nonEditableBackground': c('dropdown.background'),
  'ComboBox.ArrowButton.nonEditableBackground': c('dropdown.background'),
  'ComboBox.selectionBackground': c('quickInputList.focusBackground'),

  'Popup.borderColor': roseLine,
  'Popup.inactiveBorderColor': c('pickerGroup.border'),
  'Menu.borderColor': roseLine,
  'Menu.separatorColor': c('menu.separatorBackground'),
  'Menu.selectionBackground': c('menu.selectionBackground'),
  'Menu.selectionForeground': c('menu.selectionForeground'),
  'MenuItem.selectionBackground': c('menu.selectionBackground'),
  'MenuItem.selectionForeground': c('menu.selectionForeground'),
  'MainMenu.selectionBackground': c('menubar.selectionBackground'),
  'MainMenu.selectionForeground': c('menubar.selectionForeground'),

  'CompletionPopup.selectionBackground': c('editorSuggestWidget.selectedBackground'),
  'CompletionPopup.selectionInactiveBackground': c('list.inactiveSelectionBackground'),
  'CompletionPopup.matchForeground': c('editorSuggestWidget.highlightForeground'),
  'SearchEverywhere.Header.background': c('quickInputTitle.background'),
  'SearchEverywhere.SearchField.background': popup,
  'SearchEverywhere.Tab.selectedForeground': c('tab.activeForeground'),
  'ParameterInfo.currentParameterForeground': pink,
  'Bookmark.MnemonicAssigned.foreground': c('menu.selectionForeground'),
  'Bookmark.MnemonicAssigned.background': c('menu.selectionBackground'),
  'PresentationAssistant.Bright.Popup.foreground': text,
  'PresentationAssistant.Pale.Popup.foreground': text,

  'Link.activeForeground': c('textLink.foreground'),
  'Link.hoverForeground': c('textLink.activeForeground'),
  'Link.pressedForeground': c('textLink.activeForeground'),
  'Link.visitedForeground': violet,

  'ProgressBar.trackColor': line,
  'ProgressBar.progressColor': pink,
  'ProgressBar.indeterminateStartColor': c('badge.background'),
  'ProgressBar.indeterminateEndColor': pink,
  'Counter.background': c('activityBarBadge.background'),
  'Counter.foreground': c('activityBarBadge.foreground'),

  'Notification.background': c('notifications.background'),
  'Notification.borderColor': c('notifications.border'),
  'ToolTip.background': c('editorHoverWidget.background'),
  'ToolTip.foreground': text,
  'ToolTip.borderColor': c('editorHoverWidget.border'),
  'Editor.ToolTip.selectionBackground': c('list.activeSelectionBackground'),

  'TabbedPane.underlineColor': pink,
  'TabbedPane.hoverColor': c('tab.hoverBackground'),

  'StatusBar.Widget.hoverBackground': c('statusBarItem.hoverBackground'),
  'StatusBar.Widget.pressedBackground': c('statusBarItem.activeBackground'),
  'StatusBar.Breadcrumbs.foreground': c('breadcrumb.foreground'),
  'StatusBar.Breadcrumbs.hoverForeground': c('breadcrumb.focusForeground'),
  'StatusBar.Breadcrumbs.selectionForeground': c('breadcrumb.activeSelectionForeground'),

  'Tree.modifiedItemForeground': c('settings.modifiedItemIndicator'),
  'Tree.errorForeground': c('list.errorForeground'),
  'List.Tag.background': line,
  'List.Tag.foreground': c('descriptionForeground'),
  'SearchMatch.startBackground': pink,
  'SearchMatch.endBackground': pink,
  'SpeedSearch.background': raised,
  'SpeedSearch.foreground': text,
  'SpeedSearch.borderColor': pink,
  'SpeedSearch.errorForeground': c('errorForeground'),

  'DragAndDrop.areaBackground': alpha(pink, '10'),
  'DragAndDrop.rowBackground': alpha(pink, '26'),
  'MemoryIndicator.usedBackground': c('menu.selectionBackground'),
  'Slider.buttonColor': pink,
  'Slider.buttonBorderColor': editorBg,
  'Slider.tickColor': muted,
  'Slider.trackColor': line,
  'Review.Branch.Background': line,
  'Review.Branch.Background.Hover': c('list.activeSelectionBackground'),
  'Review.State.Background': c('list.activeSelectionBackground'),
  'Review.State.Foreground': c('descriptionForeground'),
  'Review.ChatItem.Hover': alpha(violet, '1A'),
  'VersionControl.Log.Commit.currentBranchBackground': popup,
  'VersionControl.Log.Commit.unmatchedForeground': muted,
  'VersionControl.Log.Commit.Reference.foreground': muted,
  'VersionControl.FileHistory.Commit.selectedBranchBackground': popup,
  'VersionControl.MarkerPopup.borderColor': line,
  'VersionControl.GitLog.headIconColor': yellow,
  'VersionControl.GitLog.localBranchIconColor': green,
  'VersionControl.GitLog.remoteBranchIconColor': violet,
  'VersionControl.GitLog.otherIconColor': c('descriptionForeground'),
  'VersionControl.GitLog.tagIconColor': c('descriptionForeground'),
  'VersionControl.Merge.Status.NoConflicts.foreground': green,
  'WelcomeScreen.Projects.actions.background': raised,

  ...scrollbar,
  ...projectColours,
};

// Checkboxes and radio buttons are drawn from SVGs that read these palette keys.
const colorPalette = {
  'Checkbox.Background.Default': c('checkbox.background'),
  'Checkbox.Border.Default': c('checkbox.border'),
  'Checkbox.Background.Selected': pink,
  'Checkbox.Border.Selected': pink,
  'Checkbox.Foreground.Selected': c('button.foreground'),
  'Checkbox.Background.Disabled': panel,
  'Checkbox.Border.Disabled': line,
  'Checkbox.Foreground.Disabled': c('editorLineNumber.foreground'),
  'Checkbox.Focus.Wide': roseLine,
};

const theme = {
  name: NAME,
  dark: true,
  author: 'iri',
  editorScheme: '/themes/iri-theme.xml',
  parentTheme: 'Islands Dark',
  colors: colours,
  ui,
  icons: { ColorPalette: colorPalette },
};

// ---------------------------------------------------------------------------------------------
// Editor colour scheme

const on = fg => over(fg, editorBg);
const S = {
  comment: rule('Comments'),
  doc: rule('Documentation comments'),
  keyword: rule('Keywords and control flow'),
  operator: rule('Operators'),
  string: rule('Strings'),
  escape: rule('String escapes'),
  number: rule('Numbers'),
  constant: rule('Constants'),
  func: rule('Functions'),
  type: rule('Classes and types'),
  param: rule('Parameters'),
  variable: rule('Variables'),
  property: rule('Properties'),
  builtin: rule('Built-ins'),
  namespace: rule('Namespaces'),
  tag: rule('Tags'),
  attribute: rule('Attributes'),
  heading: rule('Markdown headings'),
  bold: rule('Markdown bold'),
  italic: rule('Markdown italic'),
  link: rule('Markdown links'),
  code: rule('Markdown code'),
  invalid: rule('Invalid syntax'),
  regex: rule('Regex'),
  decorator: rule('Decorators'),
  punctuation: rule('Punctuation'),
  jsonKey: rule('JSON keys'),
  yamlKey: rule('YAML keys'),
  cssSelector: rule('CSS file selectors'),
  cssProperty: rule('CSS file property names'),
  cssValue: rule('CSS file property values'),
  cssFunction: rule('CSS functions'),
  cssNumber: rule('CSS numbers'),
  htmlTag: rule('HTML file tags'),
  htmlAttribute: rule('HTML file attributes'),
  htmlPunctuation: rule('HTML punctuation'),
  jsPunctuation: rule('JS operators and punctuation'),
  readonly: semantic('variable.readonly'),
  enumMember: semantic('enumMember'),
  macro: semantic('macro'),
  typeParameter: semantic('typeParameter'),
};

const BOX = 0, LINE = 1, WAVE = 2, STRIKE = 3, DOTTED = 5;
const BOLD = 1, ITALIC = 2;

// A VS Code token style as JetBrains text attributes.
function style(s, extra = {}) {
  const f = s.fontStyle || '';
  const font = (f.includes('bold') ? BOLD : 0) + (f.includes('italic') ? ITALIC : 0);
  return {
    FOREGROUND: s.foreground,
    ...(font ? { FONT_TYPE: font } : {}),
    ...(f.includes('underline') ? { EFFECT_COLOR: s.foreground, EFFECT_TYPE: LINE } : {}),
    ...extra,
  };
}
const underlined = s => style(s, { EFFECT_COLOR: muted, EFFECT_TYPE: LINE });

const attributes = {};
// A string value means "look like this other key".
const set = (names, value) => {
  for (const name of names.trim().split(/\s+/)) attributes[name] = value;
};

// Shared keys every language falls back to
set('TEXT', { FOREGROUND: c('editor.foreground'), BACKGROUND: editorBg });
set('DEFAULT_IDENTIFIER DEFAULT_LOCAL_VARIABLE DEFAULT_GLOBAL_VARIABLE', style(S.variable));
set('DEFAULT_KEYWORD', style(S.keyword));
set('DEFAULT_NUMBER', style(S.number));
set('DEFAULT_CONSTANT', style(S.constant));
set('DEFAULT_STRING', style(S.string));
set('DEFAULT_VALID_STRING_ESCAPE', style(S.escape));
set('DEFAULT_INVALID_STRING_ESCAPE', style(S.escape, { EFFECT_COLOR: red, EFFECT_TYPE: WAVE }));
set('DEFAULT_LINE_COMMENT DEFAULT_BLOCK_COMMENT', style(S.comment));
set('DEFAULT_DOC_COMMENT DEFAULT_DOC_COMMENT_TAG_VALUE DEFAULT_DOC_MARKUP', style(S.doc));
set('DEFAULT_DOC_COMMENT_TAG', style(S.doc, { FONT_TYPE: BOLD + ITALIC }));
set('DEFAULT_OPERATION_SIGN', style(S.operator));
set('DEFAULT_BRACES DEFAULT_BRACKETS DEFAULT_PARENTHS DEFAULT_COMMA DEFAULT_DOT DEFAULT_SEMICOLON', style(S.punctuation));
set('DEFAULT_FUNCTION_DECLARATION DEFAULT_FUNCTION_CALL DEFAULT_INSTANCE_METHOD DEFAULT_STATIC_METHOD', style(S.func));
set('DEFAULT_CLASS_NAME DEFAULT_CLASS_REFERENCE DEFAULT_INTERFACE_NAME', style(S.type));
set('DEFAULT_PARAMETER', style(S.param));
set('DEFAULT_REASSIGNED_LOCAL_VARIABLE', underlined(S.variable));
set('DEFAULT_REASSIGNED_PARAMETER', underlined(S.param));
set('DEFAULT_INSTANCE_FIELD DEFAULT_STATIC_FIELD', style(S.property));
set('DEFAULT_PREDEFINED_SYMBOL DEFAULT_LABEL', style(S.builtin));
set('DEFAULT_METADATA', style(S.decorator));
set('DEFAULT_TAG', style(S.tag));
set('DEFAULT_ATTRIBUTE', style(S.attribute));
set('DEFAULT_ENTITY', style(S.escape));
set('DEFAULT_HIGHLIGHTED_REFERENCE', { EFFECT_COLOR: muted, EFFECT_TYPE: LINE });
set('DEFAULT_TEMPLATE_LANGUAGE_COLOR', { BACKGROUND: panel });
set('CUSTOM_KEYWORD1_ATTRIBUTES', style(S.keyword));
set('CUSTOM_KEYWORD2_ATTRIBUTES', style(S.builtin));
set('CUSTOM_KEYWORD3_ATTRIBUTES', style(S.func));
set('CUSTOM_KEYWORD4_ATTRIBUTES', style(S.constant));
set('CUSTOM_STRING_ATTRIBUTES', 'DEFAULT_STRING');
set('CUSTOM_VALID_STRING_ESCAPE_ATTRIBUTES', 'DEFAULT_VALID_STRING_ESCAPE');

// Java and Kotlin
set('ANNOTATION_NAME_ATTRIBUTES', 'DEFAULT_METADATA');
set('ANNOTATION_ATTRIBUTE_NAME_ATTRIBUTES', style(S.param));
set('TYPE_PARAMETER_NAME_ATTRIBUTES', style(S.typeParameter));
set('STATIC_FINAL_FIELD_ATTRIBUTES', style(S.readonly));
set('IMPLICIT_ANONYMOUS_CLASS_PARAMETER_ATTRIBUTES', underlined(S.param));
set('KOTLIN_NAMED_ARGUMENT', style(S.param));
set('KOTLIN_LABEL', style(S.builtin));
set('KOTLIN_ENUM_ENTRY', style(S.enumMember));
set('KOTLIN_MUTABLE_VARIABLE', { EFFECT_COLOR: muted, EFFECT_TYPE: LINE });
set('KOTLIN_SMART_CAST_VALUE KOTLIN_SMART_CAST_RECEIVER KOTLIN_SMART_CONSTANT', { BACKGROUND: on(alpha(green, '1A')) });
set('KOTLIN_TYPE_PARAMETER', 'TYPE_PARAMETER_NAME_ATTRIBUTES');

// JavaScript and TypeScript
set('JS.GLOBAL_VARIABLE JS.LOCAL_VARIABLE', style(S.variable));
set('JS.GLOBAL_FUNCTION', 'DEFAULT_FUNCTION_DECLARATION');
set('JS.INSTANCE_MEMBER_FUNCTION', style(S.func));
set('JS.REGEXP', style(S.regex));
set('JS.JSX_CLIENT_COMPONENT', style(S.type));
set('JS.OPERATION_SIGN JS.BRACES JS.BRACKETS JS.PARENTHS JS.COMMA JS.DOT JS.SEMICOLON', style(S.jsPunctuation));
set('TS.TYPE_PARAMETER', style(S.typeParameter));
set('TS.MODULE_NAME', style(S.namespace));

// Python
set('PY.SELF_PARAMETER PY.PREDEFINED_USAGE', style(S.builtin));
set('PY.BUILTIN_NAME PY.PREDEFINED_DEFINITION PY.FUNCTION_CALL PY.METHOD_CALL', style(S.func));
set('PY.DECORATOR', style(S.decorator));
set('PY.KEYWORD_ARGUMENT', style(S.param));
set('PY.CLASS_DEFINITION PY.ANNOTATION', style(S.type));
set('PY.DOC_COMMENT', style(S.string)); // docstrings are strings in VS Code
set('PY.FSTRING_FRAGMENT_BRACES PY.FSTRING_FRAGMENT_COLON', style(S.escape));
set('PY.STRING.B PY.STRING.U', 'DEFAULT_STRING');

// Rust and TOML
set('org.rust.MACRO', style(S.macro));
set('org.rust.ATTRIBUTE', style(S.decorator));
set('org.rust.LIFETIME', style(S.keyword, { FONT_TYPE: ITALIC }));
set('org.rust.SELF_PARAMETER', style(S.builtin));
set('org.rust.ENUM_VARIANT', style(S.enumMember));
set('org.rust.STRUCT org.rust.ENUM org.rust.TRAIT org.rust.TYPE_ALIAS org.rust.UNION org.rust.PRIMITIVE_TYPE org.rust.TYPE_PARAMETER', style(S.type));
set('org.rust.CRATE org.rust.MODULE', style(S.namespace));
set('org.rust.FIELD', style(S.property));
set('org.rust.CONSTANT org.rust.STATIC org.rust.CONST_PARAMETER', style(S.readonly));
set('org.rust.MUT_STATIC', underlined(S.readonly));
set('org.rust.MUT_BINDING', underlined(S.variable));
set('org.rust.MUT_PARAMETER', underlined(S.param));
set('org.rust.PARAMETER', style(S.param));
set('org.rust.VARIABLE', style(S.variable));
set('org.rust.FUNCTION org.rust.FUNCTION_CALL org.rust.METHOD org.rust.METHOD_CALL org.rust.ASSOC_FUNCTION org.rust.ASSOC_FUNCTION_CALL', style(S.func));
set('org.rust.FORMAT_PARAMETER org.rust.FORMAT_SPECIFIER', style(S.escape));
set('org.rust.Q_OPERATOR', style(S.operator));
set('org.toml.KEY', style(S.yamlKey));
set('org.toml.DATE', style(S.number));

// PHP and friends
attributes['Static method access'] = style(S.func, { FONT_TYPE: ITALIC });
attributes['Static property reference ID'] = style(S.property, { FONT_TYPE: ITALIC });

// CSS
set('CSS.TAG_NAME CSS.IDENT CSS.HASH CSS.PSEUDO', style(S.cssSelector));
set('CSS.PROPERTY_NAME', style(S.cssProperty));
set('CSS.PROPERTY_VALUE CSS.COLOR', style(S.cssValue));
set('CSS.FUNCTION', style(S.cssFunction));
set('CSS.NUMBER', style(S.cssNumber));
set('CSS.URL CSS.STRING', style(S.string));
set('CSS.IMPORTANT CSS.KEYWORD', style(S.keyword));

// HTML and XML
set('HTML_TAG_NAME HTML_CUSTOM_TAG_NAME', style(S.htmlTag));
set('HTML_TAG', style(S.htmlPunctuation));
set('HTML_ATTRIBUTE_NAME', style(S.htmlAttribute));
set('HTML_ATTRIBUTE_VALUE XML_ATTRIBUTE_VALUE', 'DEFAULT_STRING');
set('HTML_ENTITY_REFERENCE XML_ENTITY_REFERENCE', style(S.escape));
set('XML_TAG_NAME XML_CUSTOM_TAG_NAME', style(S.tag));
set('XML_TAG XML_PROLOGUE', style(S.punctuation));
set('XML_ATTRIBUTE_NAME', style(S.attribute));
set('XML_NS_PREFIX', style(S.builtin));
set('MATCHED_TAG_NAME', { BACKGROUND: on(c('editorBracketMatch.background')) });

// JSON, YAML, properties
set('JSON.PROPERTY_KEY', style(S.jsonKey));
set('JSON.STRING', 'DEFAULT_STRING');
set('JSON.NUMBER', 'DEFAULT_NUMBER');
set('JSON.KEYWORD', style(S.constant));
set('JSON.VALID_ESCAPE', 'DEFAULT_VALID_STRING_ESCAPE');
set('JSON.BRACES JSON.BRACKETS JSON.COMMA JSON.COLON', style(S.punctuation));
set('YAML_SCALAR_KEY PROPERTIES.KEY', style(S.yamlKey));
set('YAML_SCALAR_VALUE YAML_SCALAR_STRING YAML_SCALAR_DSTRING YAML_SCALAR_LIST YAML_TEXT PROPERTIES.VALUE', 'DEFAULT_STRING');
set('YAML_ANCHOR', style(S.escape));
set('YAML_SIGN', style(S.punctuation));
set('PROPERTIES.INVALID_STRING_ESCAPE', 'DEFAULT_INVALID_STRING_ESCAPE');

// Markdown
set('MARKDOWN_HEADER_LEVEL_1 MARKDOWN_HEADER_LEVEL_2 MARKDOWN_HEADER_LEVEL_3 MARKDOWN_HEADER_LEVEL_4 MARKDOWN_HEADER_LEVEL_5 MARKDOWN_HEADER_LEVEL_6', style(S.heading));
set('MARKDOWN_BOLD', style(S.bold));
set('MARKDOWN_ITALIC', style(S.italic));
set('MARKDOWN_LINK_TEXT MARKDOWN_LINK_LABEL MARKDOWN_AUTO_LINK', style(S.link));
set('MARKDOWN_LINK_DESTINATION', { FOREGROUND: S.link.foreground });
set('MARKDOWN_CODE_SPAN MARKDOWN_CODE_BLOCK MARKDOWN_CODE_FENCE', style(S.code, { BACKGROUND: c('textCodeBlock.background') }));
set('MARKDOWN_BLOCK_QUOTE', { BACKGROUND: c('textBlockQuote.background') });
set('MARKDOWN_BLOCK_QUOTE_MARKER', { FOREGROUND: c('textBlockQuote.border') });
set('MARKDOWN_LIST_MARKER MARKDOWN_TABLE_SEPARATOR MARKDOWN_HRULE', style(S.punctuation));

// Regular expressions
set('REGEXP.CHARACTER', style(S.regex));
set('REGEXP.CHAR_CLASS', style(S.constant));
set('REGEXP.META', 'DEFAULT_KEYWORD');
set('REGEXP.BRACES', 'DEFAULT_BRACES');
set('REGEXP.BRACKETS', 'DEFAULT_BRACKETS');
set('REGEXP.PARENTHS', 'DEFAULT_PARENTHS');
set('REGEXP.ESC_CHARACTER REGEXP.QUOTE_CHARACTER', 'DEFAULT_VALID_STRING_ESCAPE');
set('REGEXP.REDUNDANT_ESCAPE', { FOREGROUND: muted });
set('JS.VALID_STRING_ESCAPE', 'DEFAULT_VALID_STRING_ESCAPE');

// Problems
set('ERRORS_ATTRIBUTES', { EFFECT_COLOR: red, EFFECT_TYPE: WAVE, ERROR_STRIPE_COLOR: red });
set('WARNING_ATTRIBUTES GENERIC_SERVER_ERROR_OR_WARNING', { EFFECT_COLOR: yellow, EFFECT_TYPE: WAVE, ERROR_STRIPE_COLOR: yellow });
set('INFO_ATTRIBUTES', { EFFECT_COLOR: cyan, EFFECT_TYPE: WAVE, ERROR_STRIPE_COLOR: cyan });
set('TYPO', { EFFECT_COLOR: green, EFFECT_TYPE: WAVE });
set('RUNTIME_ERROR', { EFFECT_COLOR: red, EFFECT_TYPE: DOTTED, ERROR_STRIPE_COLOR: red });
set('TEXT_STYLE_ERROR', { EFFECT_COLOR: red, EFFECT_TYPE: DOTTED });
set('TEXT_STYLE_WARNING', { EFFECT_COLOR: yellow, EFFECT_TYPE: DOTTED });
set('WRONG_REFERENCES_ATTRIBUTES', { FOREGROUND: red });
set('BAD_CHARACTER', style(S.invalid, { EFFECT_TYPE: WAVE }));
set('UNMATCHED_BRACE_ATTRIBUTES', { FOREGROUND: c('editorBracketHighlight.unexpectedBracket.foreground') });
set('NOT_USED_ELEMENT_ATTRIBUTES', { FOREGROUND: c('disabledForeground') });
set('DEPRECATED_ATTRIBUTES', { EFFECT_COLOR: text, EFFECT_TYPE: STRIKE });
set('MARKED_FOR_REMOVAL_ATTRIBUTES', { EFFECT_COLOR: red, EFFECT_TYPE: STRIKE });

// Highlights under the caret, search, links
set('MATCHED_BRACE_ATTRIBUTES', { BACKGROUND: on(c('editorBracketMatch.background')), EFFECT_COLOR: c('editorBracketMatch.border'), EFFECT_TYPE: BOX });
set('IDENTIFIER_UNDER_CARET_ATTRIBUTES', { BACKGROUND: on(c('editor.wordHighlightBackground')), ERROR_STRIPE_COLOR: cyan });
set('WRITE_IDENTIFIER_UNDER_CARET_ATTRIBUTES', { BACKGROUND: on(c('editor.wordHighlightStrongBackground')), ERROR_STRIPE_COLOR: pink });
set('TEXT_SEARCH_RESULT_ATTRIBUTES', { BACKGROUND: on(c('editor.findMatchBackground')), ERROR_STRIPE_COLOR: pink });
set('SEARCH_RESULT_ATTRIBUTES', { BACKGROUND: on(c('editor.findMatchHighlightBackground')), ERROR_STRIPE_COLOR: violet });
set('WRITE_SEARCH_RESULT_ATTRIBUTES', { BACKGROUND: on(c('editor.wordHighlightStrongBackground')), ERROR_STRIPE_COLOR: pink });
set('HYPERLINK_ATTRIBUTES CTRL_CLICKABLE', { FOREGROUND: c('textLink.foreground'), EFFECT_COLOR: c('textLink.foreground'), EFFECT_TYPE: LINE });
set('FOLLOWED_HYPERLINK_ATTRIBUTES', { FOREGROUND: violet, EFFECT_COLOR: violet, EFFECT_TYPE: LINE });
set('INACTIVE_HYPERLINK_ATTRIBUTES', { EFFECT_COLOR: muted, EFFECT_TYPE: LINE });
set('TODO_DEFAULT_ATTRIBUTES', { FOREGROUND: yellow, FONT_TYPE: ITALIC, ERROR_STRIPE_COLOR: yellow });
set('BOOKMARKS_ATTRIBUTES', { ERROR_STRIPE_COLOR: yellow });
set('LIVE_TEMPLATE_ATTRIBUTES', { EFFECT_COLOR: pink, EFFECT_TYPE: BOX });
set('LIVE_TEMPLATE_INACTIVE_SEGMENT', { EFFECT_COLOR: muted, EFFECT_TYPE: BOX });
set('TEMPLATE_VARIABLE_ATTRIBUTES', { FOREGROUND: violet });
set('INJECTED_LANGUAGE_FRAGMENT', { BACKGROUND: on(alpha(violet, '10')) });
set('FOLDED_TEXT_ATTRIBUTES', { FOREGROUND: c('descriptionForeground'), BACKGROUND: raised });
set('QUTE_BACKGROUND', { BACKGROUND: panel });

// Debugger and coverage
set('EXECUTIONPOINT_ATTRIBUTES', { BACKGROUND: on(alpha(yellow, '26')) });
set('BREAKPOINT_ATTRIBUTES', { BACKGROUND: on(alpha(red, '30')), ERROR_STRIPE_COLOR: red });
set('NOT_TOP_FRAME_ATTRIBUTES', { BACKGROUND: on(alpha(blue, '20')) });
set('DEBUGGER_INLINED_VALUES', { FOREGROUND: c('editorCodeLens.foreground'), FONT_TYPE: ITALIC });
set('DEBUGGER_INLINED_VALUES_MODIFIED', { FOREGROUND: S.string.foreground, FONT_TYPE: ITALIC });
set('DEBUGGER_INLINED_VALUES_EXECUTION_LINE', { FOREGROUND: c('descriptionForeground'), FONT_TYPE: ITALIC });
set('LINE_FULL_COVERAGE', { FOREGROUND: on(alpha(green, '66')), FONT_TYPE: BOLD });
set('LINE_PARTIAL_COVERAGE', { FOREGROUND: on(alpha(yellow, '66')), FONT_TYPE: BOLD });
set('LINE_NONE_COVERAGE', { FOREGROUND: on(alpha(red, '66')), FONT_TYPE: BOLD });

// Hints, breadcrumbs, docs
set('INLAY_DEFAULT INLINE_PARAMETER_HINT', { FOREGROUND: c('editorCodeLens.foreground'), BACKGROUND: raised });
set('INLINE_PARAMETER_HINT_CURRENT', { FOREGROUND: c('menu.selectionForeground'), BACKGROUND: c('menu.selectionBackground') });
set('INLINE_PARAMETER_HINT_HIGHLIGHTED', { FOREGROUND: text, BACKGROUND: line });
set('INLAY_TEXT_WITHOUT_BACKGROUND', { FOREGROUND: muted });
set('CODE_LENS_BORDER_COLOR', { EFFECT_COLOR: line });
set('BREADCRUMBS_DEFAULT', { FOREGROUND: c('breadcrumb.foreground') });
set('BREADCRUMBS_HOVERED', { FOREGROUND: c('breadcrumb.focusForeground'), BACKGROUND: raised });
set('BREADCRUMBS_CURRENT', { FOREGROUND: c('breadcrumb.activeSelectionForeground'), BACKGROUND: raised });
set('BREADCRUMBS_INACTIVE', { FOREGROUND: muted });
set('DOC_CODE_BLOCK', { FOREGROUND: text, BACKGROUND: c('textCodeBlock.background'), EFFECT_COLOR: line, EFFECT_TYPE: BOX });
set('DOC_CODE_INLINE', { FOREGROUND: text, BACKGROUND: line });
set('DOC_TIPS_SHORTCUT', { FOREGROUND: text, EFFECT_COLOR: muted, EFFECT_TYPE: BOX });

// Console, logs, terminal
const ANSI = ['Black', 'Red', 'Green', 'Yellow', 'Blue', 'Magenta', 'Cyan'];
for (const name of ANSI) {
  const N = name.toUpperCase();
  set(`CONSOLE_${N}_OUTPUT BLOCK_TERMINAL_${N}`, { FOREGROUND: c(`terminal.ansi${name}`) });
  set(`BLOCK_TERMINAL_${N}_BRIGHT`, { FOREGROUND: c(`terminal.ansiBright${name}`) });
  if (N !== 'BLACK') set(`CONSOLE_${N}_BRIGHT_OUTPUT`, { FOREGROUND: c(`terminal.ansiBright${name}`) });
}
set('CONSOLE_GRAY_OUTPUT BLOCK_TERMINAL_WHITE', { FOREGROUND: c('terminal.ansiWhite') });
set('CONSOLE_DARKGRAY_OUTPUT', { FOREGROUND: c('terminal.ansiBrightBlack') });
set('CONSOLE_WHITE_OUTPUT BLOCK_TERMINAL_WHITE_BRIGHT', { FOREGROUND: c('terminal.ansiBrightWhite') });
set('CONSOLE_NORMAL_OUTPUT CONSOLE_SYSTEM_OUTPUT', { FOREGROUND: c('terminal.foreground') });
set('CONSOLE_ERROR_OUTPUT', { FOREGROUND: c('terminal.ansiRed') });
set('CONSOLE_USER_INPUT', { FOREGROUND: c('terminal.ansiGreen'), FONT_TYPE: ITALIC });
set('CONSOLE_RANGE_TO_EXECUTE', { EFFECT_COLOR: green, EFFECT_TYPE: BOX });
set('LOG_ERROR_OUTPUT', { FOREGROUND: red });
set('LOG_WARNING_OUTPUT', { FOREGROUND: yellow });
set('LOG_INFO_OUTPUT', { FOREGROUND: cyan });
set('LOG_VERBOSE_OUTPUT', { FOREGROUND: blue });
set('LOG_DEBUG_OUTPUT', { FOREGROUND: c('descriptionForeground') });
set('LOG_EXPIRED_ENTRY', { FOREGROUND: c('editorLineNumber.foreground') });

// Diffs
set('DIFF_INSERTED', { BACKGROUND: on(c('diffEditor.insertedTextBackground')), ERROR_STRIPE_COLOR: green });
set('DIFF_DELETED', { BACKGROUND: on(c('diffEditor.removedTextBackground')), ERROR_STRIPE_COLOR: red });
set('DIFF_MODIFIED', { BACKGROUND: on(alpha(blue, '30')), ERROR_STRIPE_COLOR: blue });
set('DIFF_CONFLICT', { BACKGROUND: on(alpha(yellow, '30')), ERROR_STRIPE_COLOR: yellow });

// Rainbow colours, same order as VS Code's bracket pairs
for (let i = 0; i < 5; i++) set(`RAINBOW_COLOR${i}`, { FOREGROUND: c(`editorBracketHighlight.foreground${i + 1}`) });

const schemeColours = {
  CARET_COLOR: c('editorCursor.foreground'),
  CARET_ROW_COLOR: on(c('editor.lineHighlightBackground')),
  SELECTION_BACKGROUND: on(c('editor.selectionBackground')),
  LINE_NUMBERS_COLOR: c('editorLineNumber.foreground'),
  LINE_NUMBER_ON_CARET_ROW_COLOR: c('editorLineNumber.activeForeground'),
  GUTTER_BACKGROUND: c('editorGutter.background'),
  INDENT_GUIDE: on(c('editorIndentGuide.background1')),
  VISUAL_INDENT_GUIDE: on(c('editorIndentGuide.background1')),
  SELECTED_INDENT_GUIDE: on(c('editorIndentGuide.activeBackground1')),
  MATCHED_BRACES_INDENT_GUIDE_COLOR: on(c('editorIndentGuide.activeBackground1')),
  WHITESPACES: on(c('editorWhitespace.foreground')),
  RIGHT_MARGIN_COLOR: line,
  METHOD_SEPARATORS_COLOR: line,
  TEARLINE_COLOR: line,
  SELECTED_TEARLINE_COLOR: roseLine,
  FOLDED_TEXT_BORDER_COLOR: line,
  DOCUMENTATION_COLOR: c('editorHoverWidget.background'),
  LOOKUP_COLOR: c('editorSuggestWidget.background'),
  INFORMATION_HINT: c('editorHoverWidget.background'),
  QUESTION_HINT: c('editorHoverWidget.background'),
  ERROR_HINT: c('inputValidation.errorBackground'),
  HINT_BORDER: c('editorHoverWidget.border'),
  NOTIFICATION_BACKGROUND: c('list.inactiveSelectionBackground'),
  PROMOTION_PANE: c('list.inactiveSelectionBackground'),
  RECENT_LOCATIONS_SELECTION: c('list.hoverBackground'),
  INLINE_REFACTORING_SETTINGS_DEFAULT: raised,
  INLINE_REFACTORING_SETTINGS_FOCUSED: c('list.focusBackground'),
  INLINE_REFACTORING_SETTINGS_HOVERED: c('list.hoverBackground'),
  ANNOTATIONS_COLOR: c('editorCodeLens.foreground'),
  ANNOTATIONS_LAST_COMMIT_COLOR: text,
  VCS_ANNOTATIONS_COLOR_1: on(alpha(violet, '50')),
  VCS_ANNOTATIONS_COLOR_2: on(alpha(violet, '38')),
  VCS_ANNOTATIONS_COLOR_3: on(alpha(violet, '26')),
  VCS_ANNOTATIONS_COLOR_4: on(alpha(violet, '18')),
  VCS_ANNOTATIONS_COLOR_5: on(alpha(violet, '0C')),
  ADDED_LINES_COLOR: c('editorGutter.addedBackground'),
  MODIFIED_LINES_COLOR: c('editorGutter.modifiedBackground'),
  DELETED_LINES_COLOR: c('editorGutter.deletedBackground'),
  WHITESPACES_MODIFIED_LINES_COLOR: on(alpha(c('editorGutter.modifiedBackground'), '80')),
  IGNORED_ADDED_LINES_BORDER_COLOR: c('editorGutter.addedBackground'),
  IGNORED_MODIFIED_LINES_BORDER_COLOR: c('editorGutter.modifiedBackground'),
  IGNORED_DELETED_LINES_BORDER_COLOR: c('editorGutter.deletedBackground'),
  DIFF_SEPARATORS_BACKGROUND: raised,
  CONSOLE_BACKGROUND_KEY: c('terminal.background'),
  BLOCK_TERMINAL_DEFAULT_BACKGROUND: c('terminal.background'),
  BLOCK_TERMINAL_DEFAULT_FOREGROUND: c('terminal.foreground'),
  DOC_COMMENT_GUIDE: on(alpha(S.doc.foreground, '40')),
  DOC_COMMENT_LINK: c('textLink.foreground'),

  FILESTATUS_ADDED: green,
  FILESTATUS_COPIED: green,
  FILESTATUS_addedOutside: green,
  FILESTATUS_MODIFIED: blue,
  FILESTATUS_RENAMED: blue,
  FILESTATUS_modifiedOutside: blue,
  FILESTATUS_NOT_CHANGED_IMMEDIATE: blue,
  FILESTATUS_NOT_CHANGED_RECURSIVE: blue,
  FILESTATUS_DELETED: c('gitDecoration.deletedResourceForeground'),
  FILESTATUS_MERGED: c('gitDecoration.submoduleResourceForeground'),
  FILESTATUS_UNKNOWN: c('gitDecoration.untrackedResourceForeground'),
  FILESTATUS_IDEA_FILESTATUS_IGNORED: c('gitDecoration.ignoredResourceForeground'),
  'FILESTATUS_IGNORE.PROJECT_VIEW.IGNORED': c('gitDecoration.ignoredResourceForeground'),
  FILESTATUS_IDEA_FILESTATUS_DELETED_FROM_FILE_SYSTEM: c('gitDecoration.ignoredResourceForeground'),
  FILESTATUS_IDEA_FILESTATUS_MERGED_WITH_CONFLICTS: c('gitDecoration.conflictingResourceForeground'),
  FILESTATUS_IDEA_FILESTATUS_MERGED_WITH_BOTH_CONFLICTS: c('gitDecoration.conflictingResourceForeground'),
  FILESTATUS_IDEA_FILESTATUS_MERGED_WITH_PROPERTY_CONFLICTS: c('gitDecoration.conflictingResourceForeground'),
  FILESTATUS_changelistConflict: c('gitDecoration.conflictingResourceForeground'),
};
for (const [key, value] of Object.entries(scrollbar)) schemeColours[key] = value;

const xmlColour = h => h.replace('#', '');
const ORDER = ['FOREGROUND', 'BACKGROUND', 'FONT_TYPE', 'EFFECT_COLOR', 'EFFECT_TYPE', 'ERROR_STRIPE_COLOR'];
const byName = (a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);

function schemeXml() {
  const out = [`<scheme name="${NAME}" version="142" parent_scheme="Darcula">`, '  <colors>'];
  for (const [name, value] of Object.entries(schemeColours).sort(byName)) {
    out.push(`    <option name="${name}" value="${xmlColour(value)}" />`);
  }
  out.push('  </colors>', '  <attributes>');
  for (const [name, value] of Object.entries(attributes).sort(byName)) {
    if (typeof value === 'string') {
      if (!attributes[value] && !value.startsWith('DEFAULT_')) throw new Error(`${name} points at ${value}, which isn't set`);
      out.push(`    <option name="${name}" baseAttributes="${value}" />`);
      continue;
    }
    out.push(`    <option name="${name}">`, '      <value>');
    for (const key of ORDER) {
      if (value[key] === undefined) continue;
      const v = typeof value[key] === 'number' ? value[key] : xmlColour(value[key]);
      out.push(`        <option name="${key}" value="${v}" />`);
    }
    out.push('      </value>', '    </option>');
  }
  out.push('  </attributes>', '</scheme>', '');
  return out.join('\n');
}

// ---------------------------------------------------------------------------------------------
// Plugin manifest and icon

const pluginXml = `<idea-plugin>
    <id>${PLUGIN_ID}</id>
    <name>${NAME}</name>
    <version>${VERSION}</version>
    <vendor url="https://github.com/iri-dev">iri</vendor>

    <description><![CDATA[
<p>My own purple and pink theme, ported from the VS Code version. Deep violet everywhere, pink wherever you interact, and soft pastel syntax colours.</p>
<p>Built on the Islands look, so it needs a 2025.3 or newer IDE.</p>
<p><a href="https://github.com/iri-dev/iri-theme">Screenshots and source on GitHub</a></p>
    ]]></description>

    <change-notes><![CDATA[
${CHANGE_NOTES}
    ]]></change-notes>

    <idea-version since-build="253"/>
    <depends>com.intellij.modules.platform</depends>

    <extensions defaultExtensionNs="com.intellij">
        <themeProvider id="${THEME_ID}" path="/themes/iri-theme.theme.json"/>
    </extensions>
</idea-plugin>
`;

// JetBrains wants a 40px logo with the artwork inside the middle 36px.
function pluginIcon() {
  const svg = readFileSync(join(root, 'assets', 'icon.svg'), 'utf8');
  const sized = svg.replace('width="256" height="256" viewBox="0 0 100 100"', 'width="40" height="40" viewBox="-5.5 -5.5 111 111"');
  if (sized === svg) throw new Error('assets/icon.svg changed size, update pluginIcon() in build.mjs');
  return sized;
}

// ---------------------------------------------------------------------------------------------
// Write and pack

function write(path, content) {
  const full = join(pluginDir, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

function listFiles(dir) {
  return readdirSync(dir).flatMap(name => {
    const full = join(dir, name);
    return statSync(full).isDirectory() ? listFiles(full) : [full];
  });
}

// A plain zip writer, so building needs nothing but Node.
function zip(entries) {
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const { name, data } of entries) {
    const nameBytes = Buffer.from(name, 'utf8');
    const packed = deflateRawSync(data, { level: 9 });
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBytes.length, 26);
    parts.push(local, nameBytes, packed);

    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt16LE(0x0800, 8);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt16LE(time, 12);
    entry.writeUInt16LE(date, 14);
    entry.writeUInt32LE(crc, 16);
    entry.writeUInt32LE(packed.length, 20);
    entry.writeUInt32LE(data.length, 24);
    entry.writeUInt16LE(nameBytes.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, nameBytes);
    offset += local.length + nameBytes.length + packed.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, directory, end]);
}

write('META-INF/plugin.xml', pluginXml);
write('META-INF/pluginIcon.svg', pluginIcon());
write('themes/iri-theme.theme.json', JSON.stringify(theme, null, 2) + '\n');
write('themes/iri-theme.xml', schemeXml());

const entries = [{ name: 'META-INF/MANIFEST.MF', data: Buffer.from('Manifest-Version: 1.0\r\n\r\n') }];
for (const file of listFiles(pluginDir).sort()) {
  entries.push({ name: relative(pluginDir, file).split('\\').join('/'), data: readFileSync(file) });
}
const jarName = `iri-theme-${VERSION}.jar`;
writeFileSync(join(here, jarName), zip(entries));

const uiCount = Object.keys(ui).length - 1 + Object.keys(ui['*']).length;
console.log(`Wrote jetbrains/plugin: ${Object.keys(colours).length} named colours, ${uiCount} UI keys, ` +
  `${Object.keys(schemeColours).length} editor colours, ${Object.keys(attributes).length} syntax keys`);
console.log(`Packed jetbrains/${jarName} (${entries.length} files)`);
