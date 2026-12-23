import { Request, Response } from 'express';
import * as settings from '../services/integrationSettings.service';

// Admin only (see routes). None of these ever return the Zoom Client Secret.

export const getZoomSettings = async (_req: Request, res: Response): Promise<void> => {
  try {
    res.status(200).json({ success: true, data: await settings.getZoomSettingsView() });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Try the typed keys against Zoom without saving
export const testZoomSettings = async (req: Request, res: Response): Promise<void> => {
  try {
    const result = await settings.testZoomSettings(req.body || {});
    res.status(200).json({ success: result.ok, message: result.message, detail: (result as any).detail });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

// Test, then save (and switch over immediately) only if Zoom accepts the keys
export const saveZoomSettings = async (req: Request, res: Response): Promise<void> => {
  try {
    const result = await settings.saveZoomSettings(req.body || {});
    if (!result.ok) {
      res.status(400).json({ success: false, message: result.message, detail: (result as any).detail });
      return;
    }
    console.log('[zoom] Keys saved from the admin screen.');
    res.status(200).json({
      success: true,
      message: `${result.message} Saved.`,
      data: await settings.getZoomSettingsView(),
    });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};

export const deleteZoomSettings = async (_req: Request, res: Response): Promise<void> => {
  try {
    await settings.deleteZoomSettings();
    console.log('[zoom] Saved keys removed from the admin screen.');
    res.status(200).json({ success: true, message: 'Saved Zoom keys removed.', data: await settings.getZoomSettingsView() });
  } catch (error: any) {
    res.status(500).json({ success: false, message: error.message });
  }
};
