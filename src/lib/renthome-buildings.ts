const knownBuildings = ["Sky Elite", "Luxe Suites", "Sky Eclipse", "Sky Moon", "Sky Luxia", "Sky Tower", "UpTown Nuu", "Stanza"];

export function rentHomeBuilding(name: string, configured?: string) {
  const building = knownBuildings.find((value) => name.trim().toLowerCase().startsWith(value.toLowerCase() + " "));
  return building ?? configured?.trim() ?? "";
}

function inventoryBuilding(name: string) {
  const normalized = name.trim();
  if (/^(sky|elite)\s+\d+$/i.test(normalized)) return "Sky Elite";
  if (/^luxe\s+\d+$/i.test(normalized)) return "Luxe Suites";
  return rentHomeBuilding(normalized);
}

export function sameRentHomeBuilding(first: string, second: string) {
  const building = inventoryBuilding(first);
  return Boolean(building && building === inventoryBuilding(second));
}
