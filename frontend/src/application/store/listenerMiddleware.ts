import {
  createListenerMiddleware,
  type ListenerEffectAPI,
  type ThunkDispatch,
  type TypedStartListening,
  type UnknownAction,
} from '@reduxjs/toolkit';
import type { RootState } from './rootReducer';

export type AppListenerDispatch = ThunkDispatch<
  RootState,
  unknown,
  UnknownAction
>;
export type AppStartListening = TypedStartListening<
  RootState,
  AppListenerDispatch
>;
export type AppListenerEffectAPI = ListenerEffectAPI<
  RootState,
  AppListenerDispatch
>;

export const listenerMiddleware = createListenerMiddleware<
  RootState,
  AppListenerDispatch
>();

export type StartListening = AppStartListening;
