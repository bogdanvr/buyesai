(() => {
    // The front contours and bevels follow the two pieces of the 1024 × 1536 original.
    const stem = {
        rim: [[90,449], [316,450], [509,712], [705,450], [938,448], [653,930], [587,1315], [427,1315], [359,922]],
        face: [[131,477], [294,482], [507,769], [724,480], [883,480], [612,928], [548,1285], [456,1285], [399,932]],
        triangles: [0,1,2, 0,2,8, 2,3,4, 2,4,5, 2,5,8, 8,5,6, 8,6,7],
    };
    const prism = {
        rim: [[319,361], [701,361], [507,629]],
        face: [[376,397], [635,396], [502,578]],
        triangles: [0,1,2],
    };

    function geometry() {
        const vertices = [];
        for (const [part, {rim, face, triangles}] of [stem, prism].entries()) {
            const point = ([x, y], z) => [x, y, z, part];
            const quad = (a, b, c, d) => vertices.push(...a, ...b, ...c, ...a, ...c, ...d);
            for (const index of triangles) vertices.push(...point(face[index], 72));
            rim.forEach((start, i) => {
                const j = (i + 1) % rim.length;
                quad(point(start, 42), point(rim[j], 42), point(face[j], 72), point(face[i], 72));
                quad(point(start, -72), point(rim[j], -72), point(rim[j], 42), point(start, 42));
            });
        }
        return new Float32Array(vertices);
    }

    const vertexSource = `#version 300 es
        in vec4 vertex;
        uniform vec2 angle;
        uniform float time;
        out vec3 position;
        out vec3 local;
        void main() {
            local = vertex.xyz;
            vec3 p = vec3(vertex.x - 512., 838. - vertex.y, vertex.z);
            // The smaller prism hangs slightly forward and moves independently.
            p.y += 15. * sin(time * 1.15) + vertex.w * (12. + 10. * sin(time * 1.65));
            p.z += vertex.w * (24. + 16. * cos(time * 1.45));
            vec2 s = sin(angle), c = cos(angle);
            p.yz = mat2(c.x, s.x, -s.x, c.x) * p.yz;
            p.xz = mat2(c.y, -s.y, s.y, c.y) * p.xz;
            position = p;
            gl_Position = vec4(p.xy / 600., -p.z / 950., 1. - p.z / 3100.);
        }`;

    const fragmentSource = `#version 300 es
        precision highp float;
        in vec3 position;
        in vec3 local;
        uniform sampler2D glass;
        uniform float time;
        out vec4 pixel;

        float strip(float x, float width) {
            return exp(-x*x / (width*width));
        }

        void main() {
            vec3 n = normalize(cross(dFdx(position), dFdy(position)));
            vec3 view = normalize(vec3(0., 0., 3100.) - position);
            vec3 r = reflect(-view, n);
            vec4 source = texture(glass, local.xy / vec2(1024., 1536.));
            vec2 uv = position.xy / 500.;
            float edge = 1. - abs(dot(n,view));
            float sun = sin(time * .86);
            float light = r.x + .36*r.y + .46*uv.x + .21*uv.y;
            float sweep = light + .52 - 1.13*sun;
            vec3 warm = vec3(1., .39, .064);
            vec3 white = vec3(1., .87, .66);
            vec3 color;

            if (local.z < 41.99) {
                // Reflections along the thickness of the glass, including its rear edge.
                float z = (local.z + 72.) / 114.;
                float band = z + .18*uv.y - .16*sun;
                color = vec3(.18,.034,.012) + warm * (.18 + .28*edge);
                color += warm * (.45*strip(band-.15,.16) + .58*strip(band-.86,.09));
                color += white * (.68*strip(band-.21,.033) + .4*strip(band-.68,.025));
                color *= .48 + .52*strip(uv.y - .65*sun, .65);
                color += warm * (1.7*strip(z, .05) + strip(z-1., .06));
                color += white * .85*strip(z-.04,.016);
            } else {
                // Keep the artwork on the front and tint only its transparent interior.
                vec3 core = mix(vec3(.20,.037,.008), vec3(.92,.20,.012),
                                .57 + .39*sin(uv.y*3. + uv.x*1.6 + r.x));
                color = mix(core, source.rgb, source.a);
                float bevel = clamp((72. - local.z) / 30., 0., 1.);
                color += warm * (.61*strip(bevel-1.,.095) + .32*strip(bevel-.055,.055));
                color += white * .60*strip(bevel-.98,.035);
                color += warm * edge * (.6 + .4*sun);
                color += vec3(.94,.49,.18) * .28*strip(sweep,.25);
                color += white * (.28*strip(sweep,.072) + .18*strip(sweep-.19,.022));
            }
            color += white * (.19 + edge) * strip(light-.63,.13);
            pixel = vec4(color, 1.);
        }`;

    function webglRenderer(canvas, image) {
        const gl = canvas.getContext("webgl2", { antialias: true, powerPreference: "low-power" });
        if (!gl) return null;
        const program = gl.createProgram();
        for (const [type, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]]) {
            const shader = gl.createShader(type);
            gl.shaderSource(shader, source);
            gl.compileShader(shader);
            gl.attachShader(program, shader);
            gl.deleteShader(shader);
        }
        gl.linkProgram(program);
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
        gl.useProgram(program);
        const vertices = geometry();
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
        gl.bufferData(gl.ARRAY_BUFFER, vertices, gl.STATIC_DRAW);
        const attribute = gl.getAttribLocation(program, "vertex");
        gl.enableVertexAttribArray(attribute);
        gl.vertexAttribPointer(attribute, 4, gl.FLOAT, false, 0, 0);

        gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.enable(gl.DEPTH_TEST);
        const angle = gl.getUniformLocation(program, "angle");
        const time = gl.getUniformLocation(program, "time");

        return (seconds, pitch, yaw) => {
            gl.viewport(0, 0, canvas.width, canvas.height);
            gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
            gl.uniform1f(time, seconds);
            gl.uniform2f(angle, pitch, yaw);
            gl.drawArrays(gl.TRIANGLES, 0, vertices.length / 4);
        };
    }

    // Orthographic projection of the same extruded outlines for browsers without WebGL 2.
    function canvasRenderer(canvas, image) {
        const ctx = canvas.getContext("2d");
        if (!ctx) return null;
        const pieces = [stem, prism].map(({rim}) => {
            const outline = new Path2D();
            for (const [x, y] of rim) outline.lineTo(x, y);
            outline.closePath();
            return {rim, outline};
        });

        return (t, pitch, yaw) => {
            const scale = canvas.width / 1200;
            const sx = Math.sin(pitch), cx = Math.cos(pitch);
            const sy = Math.sin(yaw), cy = Math.cos(yaw);
            // Offset of the back plane in the local coordinates of the front plane.
            const dx = -114 * sy / (cy * cx), dy = -114 * sx / cx;
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            pieces.forEach(({rim, outline}, part) => {
                const lift = 15 * Math.sin(t * 1.15) + part * (12 + 10 * Math.sin(t * 1.65));
                const z = 42 + part * (24 + 16 * Math.cos(t * 1.45));
                ctx.save();
                ctx.scale(scale, scale);
                ctx.transform(cy, 0, -sx * sy, cx, 600 + z * cx * sy, 600 + z * sx);
                ctx.translate(-512, -838 - lift);

                rim.forEach(([x, y], i) => {
                    const [u, v] = rim[(i + 1) % rim.length];
                    const nx = v - y, ny = x - u;
                    const facing = nx * dx + ny * dy;
                    if (facing <= 0) return;
                    const k = facing / (nx * nx + ny * ny);
                    const side = ctx.createLinearGradient(x, y, x + nx * k, y + ny * k);
                    side.addColorStop(0, "#ffbf58");
                    side.addColorStop(.12, "#d94b04");
                    side.addColorStop(.36, "#611b06");
                    side.addColorStop(.61 + .13 * Math.sin(t + i), "#ffba62");
                    side.addColorStop(.84, "#7d2508");
                    side.addColorStop(1, "#ff9d29");
                    ctx.beginPath();
                    ctx.moveTo(x, y);
                    ctx.lineTo(u, v);
                    ctx.lineTo(u + dx, v + dy);
                    ctx.lineTo(x + dx, y + dy);
                    ctx.closePath();
                    ctx.fillStyle = side;
                    ctx.fill();
                });

                ctx.strokeStyle = "#ffb54d";
                ctx.lineWidth = 3;
                ctx.stroke(outline);
                ctx.clip(outline);
                const core = ctx.createLinearGradient(360, 500, 610, 1300);
                core.addColorStop(0, "#ff7712");
                core.addColorStop(.52, "#7a1c04");
                core.addColorStop(1, "#ed4800");
                ctx.fillStyle = core;
                ctx.fill(outline);
                ctx.drawImage(image, 0, 0);
                const light = 500 + 700 * Math.sin(.86 * t) + 580 * yaw;
                const reflection = ctx.createLinearGradient(light - 160, 900, light + 160, 750);
                reflection.addColorStop(0, "transparent");
                reflection.addColorStop(.43, "#ffab4450");
                reflection.addColorStop(.50, "#fff3c18a");
                reflection.addColorStop(.66, "#ffab4421");
                reflection.addColorStop(1, "transparent");
                ctx.globalCompositeOperation = "screen";
                ctx.fillStyle = reflection;
                ctx.fill(outline);
                ctx.restore();
            });
        };
    }

    document.addEventListener("DOMContentLoaded", async () => {
        const stage = document.querySelector(".sculpture");
        if (!stage) return;
        const button = stage.querySelector(".motion-control");
        let canvas = stage.querySelector("canvas");
        const image = stage.querySelector("img");
        const reduced = matchMedia("(prefers-reduced-motion: reduce)");
        let render, frame, last, visible = true, software = false;
        let time = 0, x = 0, y = 0, targetX = 0, targetY = 0;

        function draw(seconds, horizontal, vertical) {
            const pitch = -.12 + .10 * Math.sin(seconds * .79) - .15 * vertical;
            const yaw = Math.max(-.57, -.27 - .19 * Math.cos(seconds * .68) + .39 * horizontal);
            render(seconds, pitch, yaw);
        }

        function animate(now) {
            if (software && last && now - last < 32) {
                frame = requestAnimationFrame(animate);
                return;
            }
            const dt = last ? Math.min((now - last) / 1000, .05) : 0;
            last = now;
            time += dt;
            const ease = 1 - Math.exp(-dt * 6);
            x += (targetX - x) * ease;
            y += (targetY - y) * ease;
            draw(time, x, y);
            frame = requestAnimationFrame(animate);
        }

        function sync() {
            cancelAnimationFrame(frame);
            last = null;
            if (!render || !visible || document.hidden) return;
            if (reduced.matches) draw(0, 0, 0);
            else if (stage.classList.contains("paused")) draw(time, x, y);
            else frame = requestAnimationFrame(animate);
        }

        button.addEventListener("click", () => {
            const paused = stage.classList.toggle("paused");
            button.setAttribute("aria-label", paused ? "Включить анимацию" : "Остановить анимацию");
            sync();
        });
        await image.decode();
        function useCanvas() {
            // A canvas that has already acquired WebGL cannot switch to a 2D context.
            const replacement = canvas.cloneNode(false);
            canvas.replaceWith(replacement);
            canvas = replacement;
            software = true;
            render = canvasRenderer(canvas, image);
            canvas.hidden = !render;
            sync();
        }
        render = webglRenderer(canvas, image);
        if (!render) useCanvas();
        else {
            canvas.addEventListener("webglcontextlost", useCanvas, {once: true});
            canvas.hidden = false;
        }
        if (!render) return;

        stage.addEventListener("pointermove", event => {
            if (event.pointerType === "touch") return;
            const bounds = stage.getBoundingClientRect();
            targetX = 2 * (event.clientX - bounds.left) / bounds.width - 1;
            targetY = 2 * (event.clientY - bounds.top) / bounds.height - 1;
        });
        stage.addEventListener("pointerleave", () => { targetX = targetY = 0; });
        document.addEventListener("visibilitychange", sync);
        reduced.addEventListener("change", sync);
        new IntersectionObserver(([entry]) => {
            visible = entry.isIntersecting;
            sync();
        }).observe(stage);
        new ResizeObserver(([entry]) => {
            const density = Math.max(1.5, Math.min(devicePixelRatio, 2));
            const size = Math.min(software ? 920 : 1400, Math.round(entry.contentRect.width * density));
            canvas.width = canvas.height = size;
            sync();
        }).observe(stage);
    });
})();
