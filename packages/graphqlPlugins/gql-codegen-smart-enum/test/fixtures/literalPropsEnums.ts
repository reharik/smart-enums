/**
 * -----------------------------------------------------------------------------
 * THIS FILE IS AUTO-GENERATED. DO NOT EDIT MANUALLY.
 * Any manual changes will be overwritten by GraphQL Code Generator.
 * -----------------------------------------------------------------------------
 */

import { enumeration, type Enumeration } from '@reharik/smart-enum';

const featureFlagInput = { 'on': { enabled: true, weight: 2, ratio: 0.5, label: 'On' }, 'off': { enabled: false, weight: -1, ratio: 150, label: 'Off' } } as const;

export type FeatureFlag = Enumeration<typeof FeatureFlag>;

export const FeatureFlag = enumeration<typeof featureFlagInput>('FeatureFlag', { input: featureFlagInput });

export const enumRegistry = { FeatureFlag } as const;
