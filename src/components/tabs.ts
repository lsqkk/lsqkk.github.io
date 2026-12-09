export interface TabGroup {
  id: string;
  label: string;
  tabs: { id: string; label: string; hidden?: boolean }[];
}
