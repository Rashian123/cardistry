// On-device OCR and card recognition
// ponytail: mock implementation - add ML Kit or expo-image-manipulator + tesseract.js

import { fetchCardByNumber } from './pokemon-api';

export type RecognizedCard = {
  name: string;
  number: string;
  set: string;
  rarity?: string;
  confidence: number;
};

export async function recognizeCard(imageData: string): Promise<RecognizedCard | null> {
  // ponytail: replace with real OCR
  // 1. Extract text from image using ML Kit/Vision API
  // 2. Parse card number (e.g., "004/102")
  // 3. Parse set code if visible
  // 4. Query local card catalog
  // 5. If ambiguous, use visual matching or return candidates

  // Mock: treat imageData as card number for testing
  const mockNumber = imageData.match(/(\d{1,3})\/(\d{1,3})/)?.[0];
  if (!mockNumber) return null;

  const card = await fetchCardByNumber(mockNumber);
  return card ? { ...card, confidence: 0.95 } : null;
}

export async function extractCardNumber(imageData: string): Promise<string | null> {
  // ponytail: ML Kit text recognition
  // Look for patterns: "004/102", "SWSH090", etc.
  return null;
}

export async function extractCardName(imageData: string): Promise<string | null> {
  // ponytail: ML Kit text recognition
  // Extract name from top of card
  return null;
}
