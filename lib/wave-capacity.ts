
export type CapacityState = "normal" | "near" | "over";

export function capacityState(assigned: number, capacity: number | null | undefined): CapacityState {
  if (capacity == null) return "normal";
  if (assigned > capacity) return "over";
  if (capacity > 0 && assigned / capacity >= 0.9) return "near";
  return "normal";
}

export function previewMove(input: {
  destCapacity: number | null | undefined;
  destAssignedNow: number;
  movingCount: number;
}): { resulting: number; over: boolean; overBy: number } {
  const resulting = input.destAssignedNow + input.movingCount;
  const cap = input.destCapacity;
  const over = cap != null && resulting > cap;
  return { resulting, over, overBy: over ? resulting - cap! : 0 };
}
