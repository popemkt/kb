/** A stand-in for the browser's image, which no test DOM loads: it loads, or fails, when the test says. */
export class FakeImage extends EventTarget {
  static made: FakeImage[] = [];
  decoding = "";
  src = "";
  constructor() {
    super();
    FakeImage.made.push(this);
  }
  removeAttribute(name: string): void {
    if (name === "src") this.src = "";
  }
  settle(how: "load" | "error"): void {
    this.dispatchEvent(new Event(how));
  }
}
