export interface DeliverySource {
  id: string; name: string; section: string; text: string; page?: number; version?: string;
  example?: boolean; anchor?: string; documentKey?: string;
}
