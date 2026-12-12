import { activeSpace, scopedDatabase } from '../accounts/localScope';
import { openBrowserTimelapse } from './storage';
export const openTimelapseStore = (space = activeSpace()) => openBrowserTimelapse(scopedDatabase('piiin-timelapse', space));
export const openTimelapseTestStore = () => openBrowserTimelapse('piiin-timelapse-qa');
export const canResizeTimelapsePreview = false;
export const resizeTimelapsePreview = async (_width: number, _height: number) => {};
