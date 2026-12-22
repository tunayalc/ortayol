import * as Location from 'expo-location';

/** This phone's place as "lat,lng", asked for once and never followed. */
export async function currentPlace(): Promise<string> {
  const permission = await Location.requestForegroundPermissionsAsync();
  if (!permission.granted) throw new Error('Konum izni verilmedi. Harita linki veya koordinat girebilirsiniz.');
  if (!(await Location.hasServicesEnabledAsync())) throw new Error('Cihazın konum servisleri kapalı. Link veya koordinat girebilirsiniz.');
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const { coords } = await Promise.race([
      Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
      new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error('Konum alınamadı. Link veya koordinat girebilirsiniz.')), 20_000); }),
    ]);
    return `${coords.latitude.toFixed(6)},${coords.longitude.toFixed(6)}`;
  } finally { clearTimeout(timeout); }
}
