import {
  createListenerMiddleware,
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
export type StartListening = TypedStartListening<
  RootState,
  AppListenerDispatch
>;
export const listenerMiddleware = createListenerMiddleware<
  RootState,
  AppListenerDispatch
>();
