# Fixturist

Preview any React component in VS Code, with no fixtures to write first, including the components and hooks it depends on.

Fixturist reads a component's TypeScript prop types and generates realistic fixture data. It then renders the component beside your code using your project's own Vite setup. Child components render through their own fixtures, data-fetching hooks are mocked, and components that need a provider are stubbed. A page-level component therefore previews without fixtures for its whole tree. The generated fixtures are plain files you can edit.

## Usage

1. Open a `.tsx` file. Each exported component shows **▶ Preview · Generate fixtures** above it.
2. Click **Preview**. The first time, Fixturist:
   - writes `Button.fixture.ts` next to `Button.tsx` (in a file with several components, other components get `File.Name.fixture.ts`),
   - starts a Vite dev server for the project (default port 5199),
   - opens a preview panel beside the editor.
3. In the panel you can:
   - switch **variants**,
   - size the **viewport** to any width × height: type into the two boxes at the top (empty = fill the panel), drag the handles on the preview's right and bottom edges, ⇄ swaps width and height, ⤢ fills the panel again,
   - change any prop in the **Props** tab (below),
   - watch callback props fire in the **Actions** log,
   - choose how each child component and hook renders in the **Dependencies** tab,
   - switch the **background** (light / dark / grid), open or regenerate the fixture file.

## Props tab

Every prop has a dropdown. It starts at **Variant value** (whatever the selected variant passes) and offers what the prop's type allows:

| Prop type | Choices |
|---|---|
| any optional prop | **Not passed** (left out) |
| nullable | `null` |
| literal union / enum | each value |
| `boolean` | `true`, `false` |
| `string` / `number` | **Text…** / **Number…** (type a value), empty string / `0` |
| function | **Log to Actions**, **Do nothing**, **Function from codebase…**, **Code…** |
| `ComponentType` / `ElementType` | **Component from codebase…**, **Code…** |
| `ReactNode` / `ReactElement` | **Text…**, **Component from codebase…** (rendered as `<Picked />`), **Code…** |
| anything else | **Code…** |

- **Code…** takes any TSX expression: `(id) => console.log(id)`, `<b>Hi</b>`, `{ id: 1, tags: [] }`. `import` lines may go first, and relative paths resolve from the component's folder. Apply with **Ctrl/Cmd+Enter**. Syntax and runtime errors show under the prop. Typed and picked functions still log to **Actions**.
- **…from codebase** opens a picker. It starts with exports from the component's own imports, type-checked so the ones that fit come first. Type a name to search the whole project.
- Changes apply over whichever variant is selected and are kept when you switch variants or reload. **Reset** goes back to the variant's values. **Save as variant…** writes them into the fixture file as a new variant.

Edits to the component or its fixture file reload the preview immediately.

Commands: `Fixturist: Preview Component`, `Generate Fixtures`, `Regenerate Fixtures (overwrite)`, `Stop Preview Server`.
Preview is also in the editor title bar and the Explorer right-click menu.

## What gets generated

```ts
const base = {
  variant: "primary",
  size: "sm",
  children: "Commodo tracto",
  onClick: action("onClick"),     // logs to the Actions panel
} satisfies Props;

export default {
  component: "Button",
  variants: {
    default: base,
    "variant=secondary": { ...base, variant: "secondary" },
    "size=lg": { ...base, size: "lg" },
    loading: { ...base, loading: true },
    empty: { size: "sm", children: "" },
    "long text": { /* long strings, 8-item lists */ },
  } satisfies Record<string, Props>,
};
```

- **Variants:** a default, one per value of literal-union props (`variant`, `size`, `status`, enums), one per boolean flag, one per member of a discriminated-union props type, plus `empty` (required props only, empty strings/lists) and `long text` (overflow and wrapping).
- **Realistic values from prop names:** `email`, `avatarUrl`, `createdAt`, `price`, `title`, `description`, `phone`, `color`, … are matched to suitable fake data. The data is seeded, so it is the same on every run.
- **React types:** `ReactNode` becomes text, `ReactElement` becomes a `<span>`, `ComponentType` becomes a stub component, `Ref` and `className`/`style` props are left out, `Date` becomes a `new Date(...)`, and recursive types stop instead of looping.
- **Inherited HTML attributes** (e.g. `extends ButtonHTMLAttributes`) are skipped, except `children` and `onClick`.
- **Class instances** (MobX stores, models, services, `AxiosInstance`…) are written as `instance("UserStore", { …public data fields… })`. In the preview, any other member is a no-op method logged in the Actions tab. Its return value is guessed from the name: `…Status()` returns `200` (loaded), `…Error()` returns `null`, `is…()`/`has…()` return `false`, anything else returns a stand-in.
- **`auto("path")`** marks values too deep, too large or recursive to write out. It's a lazy stand-in you can read from, call, iterate or `await` without crashing, and it renders as nothing. Replace it with real data where a preview needs it.
- **Dates** in string props use your project's own format when one is found in the code (e.g. `yyyy-MM-dd HH:mm:ss`), otherwise ISO 8601. Numeric `…Status` fields are `200`. Top-level `shouldShow…`/`show…`/`render…` props are `true`, so content shows; the variants turn each one off.
- The file type-checks against the component (`satisfies Props`). Fixturist never overwrites an existing fixture file unless you run **Regenerate**.

## Dependencies: children and hooks

When the previewed component imports other components and hooks from your project, Fixturist follows the imports, including through barrel files and `lazy()`. It then decides how each one renders:

| | Mode | What happens | Default when |
|---|---|---|---|
| Component | **fixture** | The real component renders. Required props the parent leaves `undefined` are filled from the child's own fixtures: its `*.fixture.ts` if it has one, otherwise generated data | it has props |
| | **real** | The real component, with exactly the parent's props | it has no props |
| | **stub** | A labelled placeholder box showing the props it received; its `children` still render | it uses a hook/component that needs a provider (React Router, React Query, Redux, Apollo, urql) |
| Hook | **mock** | Returns data generated from the hook's return type, without running it | it fetches data or reads context (`fetch`, `axios`, `useQuery`, `useSWR`, `useContext`, `useSelector`, …) |
| | **real** | The real hook | otherwise |

The choices live in the fixture file, next to the variants:

```ts
  deps: {
    "src/components/UserCard.tsx#default": "fixture",
    "src/components/NavBar.tsx#NavBar": "stub", // needs <Router> (useNavigate)
    "src/hooks/useCurrentUser.ts#useCurrentUser": "mock", // fetches data (fetch)
    "src/hooks/useToggle.ts#useToggle": "real",
  },
  mocks: {
    "src/hooks/useCurrentUser.ts#useCurrentUser": () => ({
      user: { id: "mn7PnjL1", name: "Lola Jenkins", /* … */ },
      loading: false,
    }),
  },
```

Change them in the panel's **Dependencies** tab, which writes the file and reloads the preview, or edit the file directly. Mock values can be edited too. A hook set to `mock` with no entry in `mocks` uses generated data. Fixture files from v0.1 without a `deps` section keep working with the defaults.

The preview server runs in its own Node process, started in your project folder, so Babel plugins, Tailwind, PostCSS and `.env` files resolve exactly as they do under `npm run dev`. Its output appears in **Output → Fixturist**.

How it works: the preview server routes each import of a project module through a small proxy. The proxy re-exports the real module but wraps its components and hooks. The wrapper reads the current preview's settings at render time, so each open preview can configure the same child differently. React Fast Refresh still works when you edit a child.

## Providers and the setup file

Every preview is wrapped in providers based on what your project uses:

- **React Router:** a `<MemoryRouter>`.
- **mobx-react:** a store context where any store (`inject('userStore')`, `useContext(MobXProviderContext)`) is a stand-in.
- **styled-components:** a stand-in theme, so `theme.colors.anything` never crashes, just without colours. Its keys are learned from your code.
- **React Query:** a `QueryClientProvider`.
- **react-i18next:** your app's own i18n setup (the file that calls `.use(initReactI18next)`), so previews show your real copy.

For real theme colours, global CSS and app start-up, run **Fixturist: Create Preview Setup File**. It writes `fixturist.preview.tsx` in the project root, pre-filled with the stylesheets your app loads at startup and a `ThemeProvider` using your theme factory (e.g. `getTheme("", "light")`). Commit it so everyone's previews look right.

```tsx
// fixturist.preview.tsx: loaded before every preview, so it also controls module load order.
import './src/startupStages/appStores';        // e.g. load stores the way the app does
import { ThemeProvider } from 'styled-components';
import { getTheme } from './src/Common/utils/ThemeUtils';
import '@nw/design-system/style.css';

export default function FixturistPreview({ children }) {
  return <ThemeProvider theme={getTheme('', 'light')}>{children}</ThemeProvider>;
}
// export const autoProviders = false;  // turn off the automatic providers
```

**Import cycles** only work in the order the app loads them: in a cycle, the module imported first is evaluated last, so a module that calls an import at load time (`const Lottie = lazyWithFallback(...)`) fails with *"Cannot access 'X' before initialization"* when the cycle is entered elsewhere. Fixturist handles this on its own. It walks the app's imports from the entry in `index.html`, finds the cycles the previewed component reaches, and imports each one first from the module the app enters it at. Only the order changes: every module in a cycle is loaded anyway. The preview log (**Output → Fixturist**) lists the cycles it reordered.

One-time setup (config init, dependency injection) that a component expects to have run still needs the setup file. If a preview fails with *"… is not initialized"*, import those start-up modules at the top of the setup file. Imports in the setup file are evaluated before the previewed component.

## Settings

| Setting | Default | |
|---|---|---|
| `fixturist.codeLens` | `true` | Show the links above components |
| `fixturist.port` | `5199` | Preferred preview port (next free one is used if taken) |
| `fixturist.seed` | `1` | Change it to get different, still stable, data |
| `fixturist.globalImports` | `[]` | Files to import before every preview, e.g. `["src/styles/global.css"]`. When empty, `src/index.css` is used if it exists |
| `fixturist.fakerMap` | `{}` | Prop-name regex → faker method, e.g. `{ "^sku$": "string.alphanumeric" }` |
| `fixturist.writeFixtureFiles` | `true` | When off, fixtures are generated in memory and nothing is written until you click **Edit fixtures** |

## Requirements and limits

- A **Vite** project with React 18+ and TypeScript. The preview uses your `vite.config`, so aliases and plugins work as in `npm run dev`. Whole-project checker and lint overlays (vite-plugin-checker, vite-plugin-eslint) are left out of previews.
- Redux is not wrapped automatically (it needs your store): add its `<Provider>` in the setup file.
- Full pages that read route params and orchestrate many stores may sit in their loading state. Set their orchestration hook to **Mock** in the Dependencies tab, or edit its mock.
- Hooks are mocked where they are imported. A hook defined and used in the same file as the component isn't intercepted.
- New imports added while a preview is open are picked up on the next reload (the ↻ button).
- CRA/webpack projects are not supported yet.

## Development

```bash
npm install
(cd test-app && npm install)
npm test              # unit tests + extension flow against test-app
npm run build         # bundle to dist/
npm run package       # build the .vsix
```

Press **F5** ("Run Fixturist (sample app)") to open an Extension Development Host on `test-app/`.
`npm run smoke -- <files…> [--no-write] [--setup preview.tsx]` runs the preview server without VS Code and prints preview URLs.
`npx tsx scripts/panel-harness.ts <component.tsx> [exportName]` serves the real panel at http://localhost:5299 with the script standing in for VS Code.

`npx tsx scripts/audit.ts <projectRoot> [--dir src/Feature] [--out report.json]` generates fixtures for every component in a project *in memory* and type-checks them against the project's types. Nothing is written into the project. On a 4,272-component MobX app: 0 crashes, 0 type errors, about 9 ms per component.

### Layout

```
src/analyzer/   scan.ts (syntax-only, for CodeLens) · components.ts (type-checked props) · program.ts (tsconfig + project references)
src/graph/      graph.ts (import walk, component/hook classification, generated props and mocks)
src/generator/  synthesize.ts (type → value) · heuristics.ts (prop name → fake data) · variants.ts · values.ts (IR + emitter)
src/fixtures/   fixtureFile.ts (rendering, keep-or-overwrite) · editDeps.ts (AST edit of `deps`) · paths.ts
src/runtime/    server.ts (loads the project's Vite, proxies imports) · modules.ts (entry / deps / proxy module code) · providers.ts (auto providers, setup file) · worker.ts / remote.ts (server process) · loadOrder.ts (import cycles in the app's load order)
src/setup/      createSetup.ts (fixturist.preview.tsx draft: global styles, theme factory)
src/webview/    panel.ts (VS Code panel) · html.ts (panel UI)
media/client.js browser runtime: mounts the component, dependency wrappers (fixture/stub/mock), error boundary, actions → panel
```
