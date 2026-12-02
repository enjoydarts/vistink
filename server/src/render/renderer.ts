export interface RenderedDashboard {
  png: Uint8Array;
  sixColorPng: Uint8Array;
  colorIds: Uint8Array;
}

export interface Renderer {
  render(html: string): Promise<RenderedDashboard>;
}
