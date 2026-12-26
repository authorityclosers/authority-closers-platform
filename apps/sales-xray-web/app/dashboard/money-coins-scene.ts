/**
 * The glass box behind the two sums of "Money in your leads", in 3D: coins fall
 * in, on the left they lie on what is left of the floor over an ember light and
 * some slide off into it, on the right they gather. What it shows is a sum of
 * the time alone (`draw(at)`), so its last picture is the still that stands
 * where it can't run (scripts/money-coins). It never starts a frame by itself:
 * money-coins.tsx does, and fetches this only near the screen.
 */
import {
  ACESFilmicToneMapping,
  BackSide,
  BufferAttribute,
  BufferGeometry,
  Color,
  CustomBlending,
  DirectionalLight,
  DoubleSide,
  DynamicDrawUsage,
  ExtrudeGeometry,
  Float32BufferAttribute,
  FrontSide,
  HemisphereLight,
  InstancedBufferAttribute,
  InstancedMesh,
  Mesh,
  MeshBasicMaterial,
  MeshDepthMaterial,
  MeshLambertMaterial,
  MeshStandardMaterial,
  OneFactor,
  OneMinusSrcAlphaFactor,
  PCFShadowMap,
  PMREMGenerator,
  PerspectiveCamera,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  Shape,
  Vector4,
  WebGLRenderer,
  type Material,
  type Side,
  type Texture,
} from "three";

import { coinShape } from "./money-coins-coin";
import {
  DEEP,
  FALL_S,
  FLOOR,
  HOLE,
  LEDGE,
  LEDGES,
  PART,
  R,
  SOLID,
  TAP_S,
  WIDE,
  parting,
  stand,
  type Fall,
} from "./money-coins-vessel";

export type CoinsTheme = "light" | "dark";
export type Falls = {
  ledges: Fall | null;
  through: Fall | null;
  /** How many of `through` fall. */
  go: number;
  pile: Fall | null;
};

const LEFT = -WIDE / 2;
const RIGHT = WIDE / 2;
const BACK = -DEEP / 2;
const FRONT = DEEP / 2;
/** The walls are drawn this high; above it the card's own glass shows. */
const HIGH = 1.9;
/** From above one looks under the opening: it goes on this far down. */
const LOW = -0.42;
const EYE = { y: 2.75, z: 5.2 };
const TAP_COINS = 5;

const LOOK = {
  dark: {
    wall: ["#120804", "#04100b"],
    low: ["#4a1503", "#04523a"],
    floor: "#0a6a4a",
    ember: ["#e62e00", "#ff9a2e"],
    core: "#ffe0a0",
    jade: "#1fe09a",
    key: 2.7,
    sky: 0.5,
    room: 1.15,
    expose: 1.08,
  },
  light: {
    wall: ["#fff0e1", "#e0f5ed"],
    low: ["#f58a3c", "#3fbf93"],
    floor: "#5fd0a8",
    ember: ["#bf1f00", "#ff7410"],
    core: "#ffcf4a",
    jade: "#009e6b",
    key: 2.7,
    sky: 1.1,
    room: 1.1,
    expose: 1.06,
  },
} as const;

const NOISE = `
float hash(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
  return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);}
float fbm(vec2 p){return .55*noise(p)+.3*noise(p*2.1+7.)+.15*noise(p*4.3+3.);}
`;

/** What the metal sees: soft lamps above and in front, a warm room all round,
 *  so no side of a coin is ever black. */
function room(renderer: WebGLRenderer): Texture {
  const scene = new Scene();
  scene.background = new Color("#d0ab70");
  const lamp = (
    colour: string,
    by: number,
    [x, y, z]: [number, number, number],
    [w, h]: [number, number],
  ) => {
    const mesh = new Mesh(
      new PlaneGeometry(w, h),
      new MeshBasicMaterial({
        color: new Color(colour).multiplyScalar(by),
        side: DoubleSide,
      }),
    );
    mesh.position.set(x, y, z);
    mesh.lookAt(0, 0, 0);
    scene.add(mesh);
  };
  lamp("#fff4e2", 5.6, [0, 6, 2.5], [7, 2.2]);
  lamp("#fff3e0", 3.4, [-4, 3, 5], [1.6, 4]);
  lamp("#fff6e8", 3.4, [4.6, 2.4, 4.6], [1.1, 5]);
  lamp("#ffe0b0", 3.6, [0.6, 1.4, 7], [7, 2.2]);
  lamp("#ffe4b8", 3.4, [0, 3.9, 6], [10, 3.2]);
  lamp("#e8bc80", 2, [0, -1.2, 7], [12, 2.6]);
  lamp("#a87c48", 1.2, [0, -6, 1], [12, 5]);
  lamp("#ffdca0", 1.9, [0, 3.4, -6], [12, 2.4]);
  lamp("#c9975a", 1.1, [0, 1.2, -6.4], [14, 2]);
  const maker = new PMREMGenerator(renderer);
  const { texture } = maker.fromScene(scene, 0.03, 0.1, 30, { size: 128 });
  maker.dispose();
  scene.traverse((item) => {
    if (!(item instanceof Mesh)) return;
    item.geometry.dispose();
    (item.material as Material).dispose();
  });
  return texture;
}

/** Some browsers draw with the processor and don't say so when asked above:
 *  its name does. One picture could hold the page for seconds there. */
function byProcessor(renderer: WebGLRenderer): boolean {
  const gl = renderer.getContext();
  const asked = gl.getExtension("WEBGL_debug_renderer_info");
  const name = asked ? gl.getParameter(asked.UNMASKED_RENDERER_WEBGL) : "";
  return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(
    String(name),
  );
}

/** Lets the page do what waits. */
const breath = () => new Promise<void>((done) => setTimeout(done));

const ease = (x: number) => {
  const u = Math.max(0, Math.min(1, x));
  return u * u * (3 - 2 * u);
};

/** A coin comes in from behind the words, seen as through frosted glass so they
 *  stay easy to read, and is all there once it is under them. Always the whole
 *  coin at once: none is ever cut. */
const faded = (y: number) =>
  (1 - 0.78 * ease((y - SOLID) / 0.22)) * (1 - ease((y - 1.1) / 0.24));

/** The flames' own clock runs out with the coins, so the last picture is one
 *  of them: how far it has come `at` seconds in. */
export function flameClock(at: number): number {
  const [slow, end] = [1.3, FALL_S - 0.1];
  if (at <= slow) return at;
  const u = Math.min(1, (at - slow) / (end - slow));
  return slow + (end - slow) * (u - (u * u) / 2);
}

const FLAT_VERTEX = `varying vec3 vP;void main(){vP=position;
  gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`;

export class CoinsScene {
  readonly renderer: WebGLRenderer;
  private readonly scene = new Scene();
  private readonly eye = new PerspectiveCamera();
  private readonly key = new DirectionalLight("#fff1dc", 3);
  private readonly sky = new HemisphereLight("#ffffff", "#6b5b4a", 1);
  private coins: InstancedMesh | null = null;
  private readonly deep: InstancedBufferAttribute;
  private readonly fade: InstancedBufferAttribute;
  private readonly at: Float32Array;
  /** Every coin's seven numbers now, and how much the others hide it. */
  private readonly now: Float32Array;
  private readonly hidden: Float32Array;
  private readonly parts: [Fall, number][] = [];
  private readonly most: number;
  private readonly gone = { is: false };
  private readonly uniforms = {
    uT: { value: 0 },
    uFire: { value: 0 },
    uJade: { value: 0 },
    /** Opening: middle, half its width; whether coins slip, and come. */
    uHole: { value: new Vector4() },
    uLow: { value: [new Color(), new Color()] },
    uWall: { value: [new Color(), new Color()] },
    uFloor: { value: new Color() },
    uDeep: { value: new Color() },
    uHot: { value: new Color() },
    uCore: { value: new Color() },
    uGreen: { value: new Color() },
    uDark: { value: 1 },
  };

  /** Throws where this phone cannot draw it: the still stands in. */
  constructor(
    canvas: HTMLCanvasElement,
    private readonly falls: Falls,
    theme: CoinsTheme,
    { soft = false } = {},
  ) {
    const renderer = new WebGLRenderer({
      canvas,
      alpha: true,
      antialias: true,
      powerPreference: "low-power",
      // Drawn by the processor alone it would only stutter.
      failIfMajorPerformanceCaveat: !soft,
    });
    this.renderer = renderer;
    if (!soft && byProcessor(renderer)) {
      renderer.dispose();
      renderer.forceContextLoss();
      throw new Error("no graphics chip");
    }
    renderer.setClearColor(0, 0);
    renderer.toneMapping = ACESFilmicToneMapping;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = PCFShadowMap;
    const { key } = this;
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 512);
    key.shadow.bias = -0.0006;
    key.shadow.normalBias = 0.006;
    key.shadow.radius = 2.4;
    key.position.set(-1.2, 3.4, 2.7);
    key.target.position.set(0, 0.3, 0);
    Object.assign(key.shadow.camera, {
      left: -1.9,
      right: 1.9,
      top: 1.2,
      bottom: -0.8,
      near: 1.5,
      far: 6.5,
    });
    this.scene.add(key, key.target, this.sky);

    const { ledges, through, go, pile } = falls;
    const slips = ledges !== null;
    this.uniforms.uHole.value.set(
      HOLE.x,
      (HOLE.to - HOLE.from) / 2,
      slips ? 1 : 0,
      pile ? 1 : 0,
    );
    if (ledges) this.parts.push([ledges, ledges.coins]);
    if (through && go) this.parts.push([through, Math.min(go, through.coins)]);
    if (pile) this.parts.push([pile, pile.coins]);
    const falling = this.parts.reduce((sum, [, count]) => sum + count, 0);
    // Room for the ones a tap sends after them.
    this.most = falling + (through ? TAP_COINS : 0);
    const longest = Math.max(1, ...this.parts.map(([fall]) => fall.coins));
    this.at = new Float32Array(Math.max(longest, through?.coins ?? 0) * 7);
    this.now = new Float32Array(this.most * 7);
    this.hidden = new Float32Array(this.most);
    this.deep = new InstancedBufferAttribute(new Float32Array(this.most), 1);
    this.fade = new InstancedBufferAttribute(new Float32Array(this.most), 1);
    this.theme(theme);
    this.settle();
  }

  private add(shape: BufferGeometry, material: Material, order: number) {
    const mesh = new Mesh(shape, material);
    mesh.renderOrder = order;
    mesh.frustumCulled = false;
    this.scene.add(mesh);
    return mesh;
  }

  /** The inside of the box: back, sides and the right part's floor. */
  private walls() {
    const place: number[] = [];
    const facing: number[] = [];
    type P = [number, number, number];
    const quad = (a: P, b: P, c: P, d: P, n: P) => {
      place.push(...a, ...b, ...c, ...a, ...c, ...d);
      for (let i = 0; i < 6; i += 1) facing.push(...n);
    };
    const foot = parting(0);
    const slips = this.falls.ledges !== null;
    const from = slips ? foot : LEFT;
    quad(
      [LEFT, LOW, BACK],
      [RIGHT, LOW, BACK],
      [RIGHT, HIGH, BACK],
      [LEFT, HIGH, BACK],
      [0, 0, 1],
    );
    quad(
      [LEFT, LOW, FRONT],
      [LEFT, LOW, BACK],
      [LEFT, HIGH, BACK],
      [LEFT, HIGH, FRONT],
      [1, 0, 0],
    );
    quad(
      [RIGHT, LOW, BACK],
      [RIGHT, LOW, FRONT],
      [RIGHT, HIGH, FRONT],
      [RIGHT, HIGH, BACK],
      [-1, 0, 0],
    );
    quad(
      [from, FLOOR, FRONT],
      [RIGHT, FLOOR, FRONT],
      [RIGHT, FLOOR, BACK],
      [from, FLOOR, BACK],
      [0, 1, 0],
    );
    quad(
      [from, 0, FRONT],
      [RIGHT, 0, FRONT],
      [RIGHT, FLOOR, FRONT],
      [from, FLOOR, FRONT],
      [0, 0, 1],
    );
    const shape = new BufferGeometry();
    shape.setAttribute("position", new Float32BufferAttribute(place, 3));
    shape.setAttribute("normal", new Float32BufferAttribute(facing, 3));
    const wall = new MeshLambertMaterial({
      transparent: true,
      toneMapped: false,
    });
    wall.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.uniforms);
      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <common>",
          "#include <common>\nvarying vec3 vAt;varying vec3 vUp;",
        )
        .replace(
          "#include <begin_vertex>",
          "#include <begin_vertex>\nvAt=position;vUp=normal;",
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
          varying vec3 vAt;varying vec3 vUp;
          uniform float uT,uFire,uJade,uDark;uniform vec4 uHole;
          uniform vec3 uDeep,uHot,uGreen,uWall[2],uLow[2],uFloor;
          ${NOISE}
          // Where the next coins would lie: rings pressed into an empty floor.
          float places(vec2 p,float from,float to){
            if(p.x<from||p.x>to)return 0.;
            float gap=(to-from)/3.;
            float x=mod(p.x-from,gap)-gap*.5;
            float r=length(vec2(x,p.y));
            float line=smoothstep(.022,.004,abs(r-${(R * 0.92).toFixed(3)}));
            float dish=smoothstep(${(R * 0.92).toFixed(3)},${(R * 0.5).toFixed(3)},r);
            return line+dish*.28;}
          float parting(float y){float t=clamp(1.-y/1.32,0.,1.);
            return ${WIDE}*(.044-.088*smoothstep(.06,.94,t));}`,
        )
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
          float side=step(parting(vAt.y),vAt.x);
          float full=mix(uHole.z,uHole.w,side);
          vec3 high=mix(uWall[0],uWall[1],side);
          vec3 low=mix(uLow[0],uLow[1],side);
          // Nothing slips: no ember colour anywhere, only quiet warm glass.
          low=mix(low,uDark>.5?vec3(.034,.026,.021):vec3(.80,.70,.61),(1.-side)*(1.-uHole.z));
          // Deep at the foot, where the coins lie; plain behind the words.
          float sink=1.-smoothstep(-.05,.84,vAt.y);
          vec3 base=mix(high,low,sink*mix(.42,1.,full));
          if(vUp.y>.5)base=mix(mix(high,low,.6),uFloor,side*mix(.35,1.,full));
          // The sides turn away from the light, down where the coins lie: behind
          // the words the glass is one, and no corner runs through them.
          if(abs(vUp.x)>.5)base=mix(base,mix(base*base,low,.3),(uDark>.5?.6:.42)*(1.-smoothstep(.22,.8,vAt.y)));
          diffuseColor.rgb=base;
          diffuseColor.a=1.-smoothstep(1.5,1.72,vAt.y);`,
        )
        .replace(
          "#include <opaque_fragment>",
          `float shade=1.;
          #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
          {DirectionalLightShadow s=directionalLightShadows[0];
          shade=getShadow(directionalShadowMap[0],s.shadowMapSize,s.shadowIntensity,s.shadowBias,s.shadowRadius,vDirectionalShadowCoord[0]);}
          #endif
          // Real shadows where the coins lie, none that passes behind the words.
          shade=mix(1.,shade,1.-smoothstep(.3,.52,vAt.y));
          // Each side's coins throw theirs on their own side.
          if(side>.5)shade=mix(1.,shade,uHole.w*smoothstep(.16,.36,vAt.x-parting(vAt.y)));
          vec3 c=diffuseColor.rgb;
          vec2 e=vec2((vAt.x-.81)/.95,(vAt.y-.02)/.58);
          float j=side*exp(-dot(e,e)*1.4)*uJade*mix(.5,1.,uHole.w);
          c=mix(c,uGreen*(uDark>.5?.62:.8),clamp(j*(uDark>.5?.5:.42),0.,.7)*(1.-.5*step(.5,vUp.y)));
          // The heat on the left part's walls.
          vec2 h=vec2((vAt.x-uHole.x)/.86,(vAt.y+.05)/.56);
          float g=(1.-side)*uHole.z*exp(-dot(h,h)*1.35)*uFire;
          g=max(g,(1.-side)*uHole.z*(1.-smoothstep(-.08,.26,vAt.y))*.85*uFire);
          c=mix(c,mix(uDeep,uHot,g*.5),clamp(g*(uDark>.5?.78:.8),0.,1.));
          // The ember is a light: no coin's shadow lies across it.
          shade=mix(shade,1.,clamp(g*1.6,0.,1.));
          c*=mix(mix(vec3(.30,.34,.33),vec3(.24),uDark),vec3(1.),shade);
          // The slab the pile stands on, lit along its edge.
          float slab=step(.5,vUp.z)*step(${(FRONT * 0.98).toFixed(3)},vAt.z);
          float lip=pow(clamp(vAt.y/${FLOOR},0.,1.),5.);
          vec3 edge=mix(mix(high,vec3(1.),.35),mix(uGreen,vec3(1.),uDark>.5?.12:.5),side);
          c=mix(c,mix(uFloor*(uDark>.5?.55:.82),c,1.-side),slab*.8);
          c=mix(c,edge,slab*lip*mix(uDark>.5?.3:.6,.85,full));
          // An empty part: three places pressed into the floor, waiting.
          float at=(1.-full)*step(.5,vUp.y)*(side>.5?places(vAt.xz,-.06,1.6):places(vAt.xz,-1.6,-.2));
          vec3 mark=uDark>.5?mix(vec3(.36,.30,.26),uGreen,side):mix(vec3(.52,.40,.31),uGreen*.9,side);
          c=mix(c,mark,clamp(at,0.,1.)*(uDark>.5?.36:.5));
          gl_FragColor=vec4(c,diffuseColor.a);`,
        );
    };
    this.add(shape, wall, 0).receiveShadow = true;
  }

  /** The glass between the parts, and the ledges on the left. */
  private glass(slips: boolean) {
    const steps = 30;
    const curve = new Shape();
    for (let i = 0; i <= steps; i += 1) {
      const y = 0.004 + (i / steps) * HIGH;
      if (i) curve.lineTo(parting(y) - PART, y);
      else curve.moveTo(parting(y) - PART, y);
    }
    for (let i = steps; i >= 0; i -= 1) {
      const y = 0.004 + (i / steps) * HIGH;
      curve.lineTo(parting(y) + PART, y);
    }
    const bodies: Shape[] = [curve];
    if (slips)
      for (const { x0, y0, x1, y1 } of LEDGES) {
        // A broken end: the glass gave way here.
        const s = Math.sign(x1 - x0);
        const t = LEDGE * 2;
        // It ends in the side wall, and in the glass: never beyond that.
        const end = s > 0 ? x0 - 0.03 : x0 - 0.015;
        const ledge = new Shape();
        ledge.moveTo(end, y0);
        ledge.lineTo(x1 - s * 0.02, y1);
        ledge.quadraticCurveTo(
          x1 + s * 0.022,
          y1 - 0.004,
          x1 + s * 0.012,
          y1 - t * 0.5,
        );
        ledge.lineTo(x1 - s * 0.02, y1 - t);
        ledge.lineTo(end, y0 - t);
        bodies.push(ledge);
      }
    const shapes = bodies.map((body) => {
      const shape = new ExtrudeGeometry(body, {
        depth: DEEP - 0.02,
        bevelEnabled: true,
        bevelThickness: 0.01,
        bevelSize: 0.008,
        bevelSegments: 2,
        curveSegments: 6,
      });
      shape.translate(0, 0, BACK + 0.01);
      return shape;
    });
    // The parting's front as its own strip, so it knows its edges.
    const [p3, n3, a3]: number[][] = [[], [], []];
    const row = (i: number) => {
      const y = (i / 40) * HIGH;
      return [-1, 0, 1].map((a) => [
        parting(y) + a * (PART + 0.009),
        y,
        FRONT + 0.006,
        a,
      ]);
    };
    for (let i = 0; i < 40; i += 1) {
      const [low, high] = [row(i), row(i + 1)];
      for (const k of [0, 1])
        for (const c of [
          low[k]!,
          low[k + 1]!,
          high[k + 1]!,
          low[k]!,
          high[k + 1]!,
          high[k]!,
        ]) {
          p3!.push(c[0]!, c[1]!, c[2]!);
          n3!.push(0, 0, 1);
          a3!.push(c[3]!);
        }
    }
    const place = [...shapes.map((s) => s.attributes.position!.array), p3!];
    const facing = [...shapes.map((s) => s.attributes.normal!.array), n3!];
    // 9: the parting's body, 2: a ledge; the strip has its own -1 to 1.
    const across = [
      ...shapes.map((s, i) =>
        new Array<number>(s.attributes.position!.count).fill(i ? 2 : 9),
      ),
      a3!,
    ];
    shapes.forEach((shape) => shape.dispose());
    const one = (lists: ArrayLike<number>[]) => {
      const all = new Float32Array(lists.reduce((n, l) => n + l.length, 0));
      let from = 0;
      for (const list of lists) {
        all.set(list, from);
        from += list.length;
      }
      return all;
    };
    const glass = new BufferGeometry();
    glass.setAttribute("position", new BufferAttribute(one(place), 3));
    glass.setAttribute("normal", new BufferAttribute(one(facing), 3));
    glass.setAttribute("aAcross", new BufferAttribute(one(across), 1));
    const look = (side: Side) =>
      new ShaderMaterial({
        uniforms: this.uniforms,
        transparent: true,
        depthWrite: false,
        side,
        vertexShader: `attribute float aAcross;varying float vA;varying vec3 vN,vP;
          void main(){vN=normal;vP=position;vA=aAcross;
          gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
        fragmentShader: `varying float vA;varying vec3 vN,vP;uniform vec4 uHole;
          uniform float uFire,uJade,uDark;uniform vec3 uDeep,uHot,uGreen;
          float lamp(vec3 d,vec3 a,float w){return smoothstep(w,1.,dot(d,normalize(a)));}
          void main(){
            vec3 n=normalize(vN);vec3 e=normalize(cameraPosition-vP);
            if(!gl_FrontFacing)n=-n;
            float f=pow(1.-abs(dot(n,e)),3.);
            vec3 r=reflect(-e,n);
            float shine=lamp(r,vec3(-.3,1.,.5),.86)*.9+lamp(r,vec3(.8,.35,.7),.93)*.8+lamp(r,vec3(-.9,.3,.6),.93)*.7;
            float front=step(.9,vN.z);
            float top=step(.9,vN.y);
            if(front>.5&&vA>5.)discard;
            float away=length(vec2((vP.x-uHole.x)/1.1,vP.y-.05));
            float warm=step(vP.x,uHole.x+uHole.y+.5)*uHole.z*uFire*exp(-away*away*6.5);
            float cool=smoothstep(uHole.x+uHole.y,.35,vP.x)*uJade*exp(-vP.y*1.6);
            vec3 c;float a;
            if(uDark>.5){c=vec3(.42+.5*f);a=.07+.5*f+.1*top;}
            else{c=mix(vec3(.36,.46,.45),vec3(1.),clamp(shine+top*.75,0.,1.));a=.12+.5*f+.22*top;}
            c+=shine*1.1;a+=shine*.55;
            if(front>.5){
              // A thick edge: bright where it turns, clear in the middle.
              float ledge=mix(.265,.225,clamp(1.-(abs(vP.x-uHole.x)-uHole.y)/.44,0.,1.));
              float down=ledge-vP.y;
              float turn=vA<1.5?pow(abs(vA),4.)*.9+.35*smoothstep(.34,.0,abs(vA+.3)):
                (1.-smoothstep(.0,.02,down))+.35*smoothstep(.04,.062,down);
              turn=clamp(turn,0.,1.);
              if(uDark>.5){c=mix(c*.55,vec3(1.),turn);a=mix(.14,.82,turn);}
              else{
                // On a pale ground glass is seen by its dark sides.
                float rim=vA<1.5?smoothstep(.55,.8,abs(vA))*(1.-smoothstep(.84,.98,abs(vA))):0.;
                c=mix(vec3(.55,.66,.64),vec3(1.),turn);
                c=mix(c,vec3(.12,.27,.24),rim*.55);
                a=mix(.4,.96,max(turn,rim*.8));
              }
            }
            vec3 hot=mix(uDeep,uHot,clamp(warm*1.1,0.,1.));
            c=mix(c,hot*1.35,clamp(warm*1.2,0.,.88));a+=warm*.45;
            c=mix(c,uGreen,clamp(cool*.5*(1.-warm),0.,.55)*(uDark>.5?1.:.5));a+=cool*.14;
            // It ends with the walls, in the card's own glass.
            a*=1.-smoothstep(1.5,1.72,vP.y);
            gl_FragColor=vec4(c,clamp(a,0.,.96));
            #include <colorspace_fragment>
          }`,
      });
    this.add(glass, look(BackSide), 1);
    this.add(glass, look(FrontSide), 4);
  }

  /** The light under the opening: a bed of ember that goes on below, flames
   *  behind the coins, and a breath of them in front. */
  private embers() {
    const flame = (
      z: number,
      low: number,
      high: number,
      by: number,
      order: number,
    ) => {
      const wide = -LEFT + parting(0) - 0.02;
      const shape = new PlaneGeometry(wide, high - low);
      shape.translate(LEFT + wide / 2, (high + low) / 2, z);
      this.add(
        shape,
        new ShaderMaterial({
          uniforms: {
            ...this.uniforms,
            uBy: { value: by },
            uTop: { value: high },
          },
          transparent: true,
          depthWrite: false,
          depthTest: order < 3,
          blending: CustomBlending,
          blendSrc: OneFactor,
          blendDst: OneMinusSrcAlphaFactor,
          vertexShader: FLAT_VERTEX,
          fragmentShader: `varying vec3 vP;uniform vec4 uHole;
            uniform float uT,uFire,uDark,uBy,uTop;uniform vec3 uDeep,uHot,uCore;${NOISE}
            void main(){
              float x=(vP.x-uHole.x)/(uHole.y+.06);
              // One light from below: hottest in the opening, stirred a little
              // by slow air, so it is a glow with life in it and never a shape.
              float q=fbm(vec2(vP.x*2.6,vP.y*1.9-uT*1.25));
              float r=fbm(vec2(vP.x*5.+3.,vP.y*3.4-uT*1.9));
              float up=vP.y-uTop*(q-.5)*.62;
              float bed=(1.-smoothstep(-.12,.3,vP.y+(.5-q)*.12))*(.5+.5*exp(-x*x*.5));
              float rise=exp(-pow(abs(x)*(.84+.3*clamp(vP.y,0.,1.)),2.4))
                *(1.-smoothstep(-.24,uTop,up))*(1.-smoothstep(uTop*.6,uTop,vP.y));
              float g=clamp(max(bed*.84,rise*1.14)*(.9+.2*r),0.,1.)*clamp(uFire*1.2,0.,1.15)*uBy;
              // The side wall takes over before the back one ends.
              g*=smoothstep(-1.66,-1.3,vP.x)*.55+.45;
              vec3 c=mix(uDark>.5?uDeep:mix(uDeep,uHot,.3),uHot,smoothstep(.3,.86,g));
              c=mix(c,uCore,smoothstep(.66,1.04,g)*.72);
              // Sparks, few and small, that rise and go out.
              vec2 s=vec2(vP.x*9.,vP.y*7.-uT*1.6);vec2 cell=floor(s);
              float pick=hash(cell+3.);
              vec2 off=fract(s)-.5-.32*(vec2(hash(cell+9.),hash(cell+17.))-.5);
              float spark=step(.8,pick)*smoothstep(.13,.02,length(off*vec2(.8,1.)))
                *exp(-x*x*.7)*smoothstep(.02,.16,vP.y)*(1.-smoothstep(.3,uTop,vP.y))*step(.9,uBy);
              float a=smoothstep(.0,uDark>.5?.72:.66,g);
              // Only over the glow: on pale glass a spark is a speck of dust.
              spark*=.9*(uDark>.5?1.:smoothstep(.45,.9,a));
              float all=spark+a*(1.-spark);
              c=mix(c,mix(uCore,vec3(1.),.35),spark/max(all,.001));a=all;
              gl_FragColor=vec4(c,1.);
              #include <colorspace_fragment>
              gl_FragColor.rgb*=a;gl_FragColor.a=a*(uDark>.5?.82:1.);
            }`,
        }),
        order,
      );
    };
    flame(BACK + 0.03, LOW, 0.62, 1, 1.5);
    flame(FRONT + 0.004, -0.12, 0.2, 0.5, 5);
  }

  /** All coins in one call. */
  private metal(): InstancedMesh {
    const gold = new MeshStandardMaterial({
      metalness: 1,
      roughness: 0.27,
      vertexColors: true,
      transparent: true,
    });
    gold.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.uniforms);
      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <common>",
          `#include <common>
          varying vec3 vAt;varying float vTone,vDeep,vFade;attribute float aDeep,aFade;`,
        )
        .replace(
          "#include <begin_vertex>",
          `#include <begin_vertex>
          vAt=(instanceMatrix*vec4(position,1.)).xyz;vTone=color.r;vDeep=aDeep;vFade=aFade;`,
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
          varying vec3 vAt;varying float vTone,vDeep,vFade;
          uniform float uT,uFire,uJade,uDark;uniform vec4 uHole;
          uniform vec3 uDeep,uHot,uGreen;${NOISE}`,
        )
        .replace(
          "void main() {",
          `#if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
          float shadeAt(){DirectionalLightShadow s=directionalLightShadows[0];
            return getShadow(directionalShadowMap[0],s.shadowMapSize,s.shadowIntensity,s.shadowBias,s.shadowRadius,vDirectionalShadowCoord[0]);}
          #endif
          void main() {`,
        )
        .replace(
          "#include <color_fragment>",
          `#include <color_fragment>
          float left=step(vAt.x,-.08)*uHole.z;
          vec3 gold=mix(vec3(.26,.10,.014),vec3(1.,.70,.25),clamp(vTone,0.,1.));
          diffuseColor.rgb=gold*max(1.,vTone);
          // The whole coin comes out of the glass at once, never a part of it.
          diffuseColor.a=vFade;
          // In the ember it burns away, grain by grain.
          float burn=(vAt.y+.03)/.16-fbm(vAt.xy*11.+vAt.z*5.)*.62;
          if(left>.5&&burn<0.)discard;
          float edge=left*(1.-smoothstep(0.,.32,burn));
          vec2 hh=vec2((vAt.x-uHole.x)/.66,(vAt.y+.02)/.4);
          float heat=left*uFire*exp(-dot(hh,hh)*1.5);`,
        )
        .replace(
          "#include <lights_fragment_end>",
          `#include <lights_fragment_end>
          // What lies deep in the pile sees less of the room.
          float seen=mix(1.,.34,vDeep);
          #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
          seen*=mix(.5,1.,shadeAt());
          #endif
          reflectedLight.indirectSpecular*=seen;
          // The light of its own side, from below, on the metal that faces it.
          vec3 back=reflect(-geometryViewDir,normal);
          float under=smoothstep(.05,-.75,back.y)*(.35+.65*vTone)*(1.-smoothstep(.1,.75,vAt.y));
          vec3 own=mix(uGreen*uJade*.24,mix(uDeep,uHot,.35)*uFire*1.1,left);
          reflectedLight.indirectSpecular+=own*under*(uDark>.5?1.:.6);`,
        )
        .replace(
          "#include <emissivemap_fragment>",
          `#include <emissivemap_fragment>
          totalEmissiveRadiance+=mix(uDeep,uHot,heat)*heat*(uDark>.5?.42:.24)*(.5+.5*vTone);
          totalEmissiveRadiance+=mix(uDeep,uHot,.75)*edge*3.2*uFire;`,
        );
    };
    const shape = coinShape();
    shape.setAttribute("aDeep", this.deep);
    shape.setAttribute("aFade", this.fade);
    this.fade.setUsage(DynamicDrawUsage);
    this.deep.setUsage(DynamicDrawUsage);
    const coins = new InstancedMesh(shape, gold, this.most);
    coins.instanceMatrix.setUsage(DynamicDrawUsage);
    coins.castShadow = coins.receiveShadow = true;
    // Its shadow grows as the coin comes out from behind the words.
    const dark = new MeshDepthMaterial();
    dark.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace(
          "#include <common>",
          "#include <common>\nattribute float aFade;",
        )
        .replace(
          "#include <begin_vertex>",
          "#include <begin_vertex>\ntransformed*=smoothstep(.35,.95,aFade);",
        );
    };
    coins.customDepthMaterial = dark;
    coins.frustumCulled = false;
    coins.renderOrder = 2;
    this.scene.add(coins);
    return coins;
  }

  theme(theme: CoinsTheme) {
    const look = LOOK[theme];
    const u = this.uniforms;
    u.uDark.value = theme === "dark" ? 1 : 0;
    look.wall.forEach((colour, i) => u.uWall.value[i]!.set(colour));
    look.low.forEach((colour, i) => u.uLow.value[i]!.set(colour));
    u.uFloor.value.set(look.floor);
    u.uDeep.value.set(look.ember[0]);
    u.uHot.value.set(look.ember[1]);
    u.uCore.value.set(look.core);
    u.uGreen.value.set(look.jade);
    this.key.intensity = look.key;
    this.sky.intensity = look.sky;
    this.scene.environmentIntensity = look.room;
    this.renderer.toneMappingExposure = look.expose;
  }

  /** The front of the box is a window: its foot is the card's glass's foot. */
  size(width: number, height: number, ratio: number) {
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(width, height, false);
    const { eye } = this;
    const k = 1 / (EYE.z - FRONT);
    const high = (height / width) * WIDE;
    eye.position.set(0, EYE.y, EYE.z);
    eye.projectionMatrix.makePerspective(
      LEFT * k,
      RIGHT * k,
      (high - EYE.y) * k,
      -EYE.y * k,
      1,
      12,
    );
    eye.projectionMatrixInverse.copy(eye.projectionMatrix).invert();
  }

  /** Its shapes, the room the metal sees and its programs, made off the page's own time
   *  where the phone can, and a part at a time: a tap between them is heard. */
  async ready(): Promise<void> {
    await breath();
    if (this.gone.is) return;
    const slips = this.falls.ledges !== null;
    this.walls();
    this.glass(slips);
    if (slips) this.embers();
    if (this.most) this.coins = this.metal();
    await breath();
    if (this.gone.is) return;
    this.scene.environment = room(this.renderer);
    await breath();
    if (this.gone.is) return;
    this.place(FALL_S, null);
    await this.renderer.compileAsync(this.scene, this.eye);
    await breath();
  }

  /** How much of each coin the others hide at the end: it is born with it. */
  private settle() {
    let from = 0;
    for (const [fall, count] of this.parts) {
      stand(fall, FALL_S, this.at);
      const { at } = this;
      for (let i = 0; i < count; i += 1) {
        let over = 0;
        for (let b = 0; b < count; b += 1) {
          if (b === i) continue;
          const [x, y, z] = [0, 1, 2].map(
            (k) => at[b * 7 + k]! - at[i * 7 + k]!,
          ) as [number, number, number];
          const up = y * 0.75 + z * 0.6;
          const long = Math.hypot(x, y, z);
          if (up > 0 && long < 0.42) over += (up / long) * (1 - long / 0.42);
        }
        this.hidden[from + i] = Math.min(1, over * 0.62);
      }
      from += count;
    }
  }

  private place(at: number, tap: number | null) {
    const { coins } = this;
    if (!coins) return;
    const seen: { from: number; deep: number; fade: number }[] = [];
    let n = 0;
    const read = (fall: Fall, count: number, when: number) => {
      stand(fall, when, this.at);
      this.now.set(this.at.subarray(0, count * 7), n * 7);
      for (let i = 0; i < count; i += 1, n += 1) {
        const y = this.now[n * 7 + 1]!;
        seen.push({
          from: n * 7,
          deep: this.hidden[n] ?? 0,
          fade: faded(y),
        });
      }
    };
    for (const [fall, count] of this.parts) read(fall, count, at);
    const { through } = this.falls;
    if (through) read(through, TAP_COINS, tap ?? -1);
    // The faint ones last: they lie over what is behind them and cut nothing.
    seen.sort((a, b) => b.fade - a.fade);
    const m = coins.instanceMatrix.array as Float32Array;
    seen.forEach(({ from, deep, fade }, i) => {
      const [px, py, pz, x, y, z, w] = this.now.subarray(
        from,
        from + 7,
      ) as unknown as [number, number, number, number, number, number, number];
      const k = i * 16;
      m[k] = 1 - 2 * (y * y + z * z);
      m[k + 1] = 2 * (x * y + w * z);
      m[k + 2] = 2 * (x * z - w * y);
      m[k + 3] = 0;
      m[k + 4] = 2 * (x * y - w * z);
      m[k + 5] = 1 - 2 * (x * x + z * z);
      m[k + 6] = 2 * (y * z + w * x);
      m[k + 7] = 0;
      m[k + 8] = 2 * (x * z + w * y);
      m[k + 9] = 2 * (y * z - w * x);
      m[k + 10] = 1 - 2 * (x * x + y * y);
      m[k + 11] = 0;
      m[k + 12] = px;
      m[k + 13] = py;
      m[k + 14] = pz;
      m[k + 15] = 1;
      this.deep.array[i] = deep;
      this.fade.array[i] = fade;
    });
    coins.instanceMatrix.needsUpdate = true;
    this.deep.needsUpdate = true;
    this.fade.needsUpdate = true;
  }

  /** The picture `at` seconds into the fall; `tap`: since the left was tapped,
   *  `lit`: since the right was. */
  draw(at: number, tap: number | null = null, lit: number | null = null) {
    if (this.gone.is) return false;
    if (this.renderer.getContext().isContextLost()) return false;
    const u = this.uniforms;
    const { ledges, pile } = this.falls;
    // Brighter while they fall into it, then calm.
    const flare =
      0.2 * ease((at - 0.25) / 0.4) * (1 - ease((at - 1.35) / 0.8)) +
      (tap === null
        ? 0
        : 0.22 * ease(tap / 0.3) * (1 - ease((tap - 0.6) / 0.55)));
    u.uFire.value = ledges ? 0.46 + 0.34 * ease(at / 0.7) + flare : 0;
    u.uJade.value =
      (pile ? 0.55 + 0.4 * ease(at / 0.9) : 0.3) +
      (lit === null
        ? 0
        : 0.5 * ease(lit / 0.16) * (1 - ease((lit - 0.2) / 0.8)));
    u.uT.value = 7 + flameClock(at) + (tap === null ? 0 : tapClock(tap));
    this.place(at, tap);
    this.renderer.render(this.scene, this.eye);
    return true;
  }

  end() {
    if (this.gone.is) return;
    this.gone.is = true;
    this.scene.traverse((item) => {
      if (!(item instanceof Mesh)) return;
      item.geometry.dispose();
      (item.material as Material).dispose();
    });
    this.coins?.customDepthMaterial?.dispose();
    this.coins?.dispose();
    this.key.dispose();
    this.scene.environment?.dispose();
    this.renderer.dispose();
    if (!this.renderer.getContext().isContextLost())
      this.renderer.forceContextLoss();
  }
}

/** A tap stirs the flames and leaves them where they were, a whole round of
 *  nothing: they rise for a moment and lie back down. */
function tapClock(tap: number): number {
  const u = Math.min(1, tap / TAP_S);
  return Math.sin(u * Math.PI) * 0.5;
}
