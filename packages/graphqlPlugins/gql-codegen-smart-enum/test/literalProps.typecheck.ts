/**
 * Compile-time assertions for non-string `@enumMeta` props. This file is
 * typechecked (`npm run typecheck`) but never executed. The fixture is the
 * plugin's real output for `fixtures/literalProps.graphql`; plugin.test.ts
 * fails if the two drift apart.
 *
 * Each prop is pinned two ways: the expected literal is assignable, and
 * `Exclude<Prop, Literal>` is `never`. If the plugin emitted `'true'`, the
 * first check fails. If the prop widened to `boolean`, `number` or `string`,
 * the second one fails.
 */
import { FeatureFlag } from './fixtures/literalPropsEnums.js';

// -- boolean props are `true` / `false`, not `'true'` or `boolean` ------------

export const onEnabled: true = FeatureFlag.on.enabled;
declare const excessOnEnabled: Exclude<typeof FeatureFlag.on.enabled, true>;
export const onEnabledIsExact: never = excessOnEnabled;

export const offEnabled: false = FeatureFlag.off.enabled;
declare const excessOffEnabled: Exclude<typeof FeatureFlag.off.enabled, false>;
export const offEnabledIsExact: never = excessOffEnabled;

// -- int and float props are numeric literals ---------------------------------

export const onWeight: 2 = FeatureFlag.on.weight;
declare const excessOnWeight: Exclude<typeof FeatureFlag.on.weight, 2>;
export const onWeightIsExact: never = excessOnWeight;

export const offWeight: -1 = FeatureFlag.off.weight;
declare const excessOffWeight: Exclude<typeof FeatureFlag.off.weight, -1>;
export const offWeightIsExact: never = excessOffWeight;

export const onRatio: 0.5 = FeatureFlag.on.ratio;
declare const excessOnRatio: Exclude<typeof FeatureFlag.on.ratio, 0.5>;
export const onRatioIsExact: never = excessOnRatio;

export const offRatio: 150 = FeatureFlag.off.ratio;

// -- string props are unchanged: still string literals ------------------------

export const onLabel: 'On' = FeatureFlag.on.label;
declare const excessOnLabel: Exclude<typeof FeatureFlag.on.label, 'On'>;
export const onLabelIsExact: never = excessOnLabel;

// @ts-expect-error a boolean prop is not a string
export const enabledIsNotString: string = FeatureFlag.on.enabled;
