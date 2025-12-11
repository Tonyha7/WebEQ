const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
const canvas = document.getElementById('eqCanvas');
const ctx = canvas.getContext('2d');
const fileInput = document.getElementById('audioFile');
const playBtn = document.getElementById('playBtn');
const stopBtn = document.getElementById('stopBtn');
const exportBtn = document.getElementById('exportBtn');
const statusDiv = document.getElementById('status');
const progressBar = document.getElementById('progressBar');
const currentTimeEl = document.getElementById('currentTime');
const totalTimeEl = document.getElementById('totalTime');

let audioBuffer = null;
let sourceNode = null;
let analyser = audioCtx.createAnalyser();
analyser.fftSize = 8192; // Increased for better resolution
analyser.smoothingTimeConstant = 0.6; // Faster response
analyser.minDecibels = -100;
analyser.maxDecibels = -10; // Adjusted for better visibility

// Playback State
let isPlaying = false;
let startTime = 0;
let playbackOffset = 0;
let playbackRate = 1.0;

// Master Gain
const masterGain = audioCtx.createGain();
masterGain.connect(audioCtx.destination);

// Filter Chain
let filters = []; // Array of { node: BiquadFilterNode, type: 'peaking', ... }
// We will connect Source -> Filter[0] -> Filter[1] ... -> Analyser -> MasterGain -> Destination

// UI State
let width, height;
let draggingFilter = null;
let hoveredFilter = null;

// Constants
const MIN_FREQ = 20;
const MAX_FREQ = 20000;
const MIN_DB = -60; // Extended range for better visibility
const MAX_DB = 30;

const FILTER_COLORS = [
    '#FF5252', // Red
    '#448AFF', // Blue
    '#69F0AE', // Green
    '#FFD740', // Amber
    '#E040FB', // Purple
    '#18FFFF', // Cyan
    '#FF6E40'  // Deep Orange
];

// Resize Canvas
function resize() {
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    canvas.width = width;
    canvas.height = height;
}
window.addEventListener('resize', resize);
resize();

// --- Audio Loading ---

fileInput.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    statusDiv.textContent = 'Loading...';
    playBtn.disabled = true;
    exportBtn.disabled = true;

    const arrayBuffer = await file.arrayBuffer();
    try {
        audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
        statusDiv.textContent = 'Loaded: ' + file.name;
        playBtn.disabled = false;
        exportBtn.disabled = false;
        progressBar.disabled = false;
        progressBar.max = audioBuffer.duration;
        totalTimeEl.textContent = formatTime(audioBuffer.duration);
        reconnectGraph(); // Ensure graph is ready
    } catch (err) {
        statusDiv.textContent = 'Error loading file';
        console.error(err);
    }
});

function formatTime(seconds) {
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
}

// --- Playback Control ---

function playAudio(offset) {
    if (!audioBuffer) return;
    if (audioCtx.state === 'suspended') audioCtx.resume();

    if (sourceNode) {
        sourceNode.stop();
        sourceNode.disconnect();
    }

    sourceNode = audioCtx.createBufferSource();
    sourceNode.buffer = audioBuffer;
    
    reconnectGraph();

    sourceNode.start(0, offset);
    startTime = audioCtx.currentTime - offset;
    playbackOffset = offset;
    isPlaying = true;
    
    sourceNode.onended = () => {
        if (audioCtx.currentTime - startTime >= audioBuffer.duration) {
            isPlaying = false;
            playbackOffset = 0;
            progressBar.value = 0;
            currentTimeEl.textContent = "00:00";
            playBtn.innerHTML = '<i class="fas fa-play"></i> Play';
        }
    };
}

playBtn.addEventListener('click', () => {
    if (isPlaying) {
        // Pause behavior
        if (sourceNode) {
            sourceNode.stop();
            sourceNode = null;
        }
        isPlaying = false;
        // playbackOffset is already updated in loop or we calculate it here
        playbackOffset = audioCtx.currentTime - startTime;
        playBtn.innerHTML = '<i class="fas fa-play"></i> Play';
    } else {
        playAudio(playbackOffset);
        playBtn.innerHTML = '<i class="fas fa-pause"></i> Pause';
    }
});

stopBtn.addEventListener('click', () => {
    if (sourceNode) {
        sourceNode.stop();
        sourceNode = null;
    }
    isPlaying = false;
    playbackOffset = 0;
    progressBar.value = 0;
    currentTimeEl.textContent = "00:00";
    playBtn.innerHTML = '<i class="fas fa-play"></i> Play';
});

progressBar.addEventListener('input', () => {
    const seekTime = parseFloat(progressBar.value);
    currentTimeEl.textContent = formatTime(seekTime);
    playbackOffset = seekTime;
    if (isPlaying) {
        playAudio(seekTime);
    }
});

// --- Filter Management ---

function createFilter(freq, gain, q, type = 'peaking') {
    const filter = audioCtx.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    filter.gain.value = gain;
    filter.Q.value = q;
    const color = FILTER_COLORS[filters.length % FILTER_COLORS.length];
    return { node: filter, id: Math.random(), color: color };
}

function addFilter(x, y) {
    const freq = xToFreq(x);
    const gain = yToDb(y);
    const filterObj = createFilter(freq, gain, 1.0);
    filters.push(filterObj);
    reconnectGraph();
    return filterObj;
}

function removeFilter(filterObj) {
    const index = filters.indexOf(filterObj);
    if (index > -1) {
        filters.splice(index, 1);
        // Disconnect the removed node to be safe
        filterObj.node.disconnect();
        reconnectGraph();
    }
}

function reconnectGraph() {
    // Disconnect everything first to avoid errors? 
    // Actually, it's better to just rebuild the chain.
    
    // Start point
    let currentSource = sourceNode;

    // If we are playing, we need to reconnect the source
    // If not playing, we just prepare the chain for when we start
    
    // Disconnect all existing filters from each other
    filters.forEach(f => f.node.disconnect());
    
    if (sourceNode) {
        sourceNode.disconnect();
        currentSource = sourceNode;
    }

    // Chain filters
    let lastNode = currentSource;
    
    filters.forEach(f => {
        if (lastNode) lastNode.connect(f.node);
        lastNode = f.node;
    });

    // Connect last filter to Analyser
    if (lastNode) lastNode.connect(analyser);
    
    // Analyser -> Master -> Destination
    analyser.disconnect();
    analyser.connect(masterGain);
}

// --- Coordinate Mapping ---

function freqToX(freq) {
    // Logarithmic scale
    // x = width * (log(freq) - log(min)) / (log(max) - log(min))
    const logFreq = Math.log(freq);
    const logMin = Math.log(MIN_FREQ);
    const logMax = Math.log(MAX_FREQ);
    return width * (logFreq - logMin) / (logMax - logMin);
}

function xToFreq(x) {
    const logMin = Math.log(MIN_FREQ);
    const logMax = Math.log(MAX_FREQ);
    const logFreq = logMin + (x / width) * (logMax - logMin);
    return Math.exp(logFreq);
}

function dbToY(db) {
    // Linear scale: Top is +30dB, Bottom is -30dB
    // y = height * (1 - (db - min) / (max - min))
    return height * (1 - (db - MIN_DB) / (MAX_DB - MIN_DB));
}

function yToDb(y) {
    return MIN_DB + (1 - y / height) * (MAX_DB - MIN_DB);
}

// --- Drawing ---

function drawGrid() {
    ctx.strokeStyle = '#333';
    ctx.lineWidth = 1;
    ctx.beginPath();

    // Freq lines
    const freqs = [20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000];
    freqs.forEach(f => {
        const x = freqToX(f);
        ctx.moveTo(x, 0);
        ctx.lineTo(x, height);
        ctx.fillStyle = '#666';
        ctx.fillText(f < 1000 ? f + 'Hz' : (f/1000) + 'k', x + 2, height - 5);
    });

    // dB lines
    // Draw lines every 10dB, but label every 20dB if crowded
    for (let db = MIN_DB; db <= MAX_DB; db += 10) {
        const y = dbToY(db);
        ctx.moveTo(0, y);
        ctx.lineTo(width, y);
        ctx.fillStyle = '#666';
        if (db % 20 === 0 || db === 0) {
             ctx.fillText(db + 'dB', 5, y - 2);
        }
    }
    ctx.stroke();
    
    // 0dB line
    ctx.strokeStyle = '#888';
    ctx.beginPath();
    const y0 = dbToY(0);
    ctx.moveTo(0, y0);
    ctx.lineTo(width, y0);
    ctx.stroke();
}

function drawSpectrum() {
    const bufferLength = analyser.frequencyBinCount;
    const dataArray = new Uint8Array(bufferLength);
    analyser.getByteFrequencyData(dataArray);

    ctx.beginPath();
    ctx.strokeStyle = 'rgba(100, 200, 255, 0.3)';
    ctx.fillStyle = 'rgba(100, 200, 255, 0.1)';
    ctx.lineWidth = 2;

    const minDb = analyser.minDecibels;
    const maxDb = analyser.maxDecibels;

    for (let i = 0; i < bufferLength; i++) {
        const freq = i * audioCtx.sampleRate / (2 * bufferLength);
        if (freq < MIN_FREQ || freq > MAX_FREQ) continue;
        
        const x = freqToX(freq);
        
        // Convert byte to dB
        const db = minDb + (dataArray[i] / 255) * (maxDb - minDb);
        const y = dbToY(db);

        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
    }
    // Close the shape for filling
    ctx.lineTo(width, height);
    ctx.lineTo(0, height);
    ctx.stroke();
    ctx.fill();
}

function getMagResponse(freq) {
    // Calculate magnitude response of all filters at this frequency
    // We need to sum the dB values
    let totalDb = 0;
    
    // We can't use getFrequencyResponse for a single freq easily without arrays
    // But we can compute biquad response manually or use the API with size 1 arrays
    
    if (filters.length === 0) return 0;

    const freqArray = new Float32Array([freq]);
    const magArray = new Float32Array(1);
    const phaseArray = new Float32Array(1);

    for (let f of filters) {
        f.node.getFrequencyResponse(freqArray, magArray, phaseArray);
        // mag is linear gain, convert to dB
        if (magArray[0] > 0) {
            totalDb += 20 * Math.log10(magArray[0]);
        }
    }
    return totalDb;
}

function drawResponseCurve() {
    if (filters.length === 0) {
        ctx.beginPath();
        const y0 = dbToY(0);
        ctx.moveTo(0, y0);
        ctx.lineTo(width, y0);
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 3;
        ctx.stroke();
        return;
    }

    // Sort filters by frequency for gradient
    const sortedFilters = [...filters].sort((a, b) => a.node.frequency.value - b.node.frequency.value);
    
    // Create gradient based on filter positions
    const gradient = ctx.createLinearGradient(0, 0, width, 0);
    if (sortedFilters.length > 0) {
        sortedFilters.forEach(f => {
            let x = freqToX(f.node.frequency.value);
            let stop = x / width;
            stop = Math.max(0, Math.min(1, stop));
            gradient.addColorStop(stop, f.color);
        });
    } else {
        gradient.addColorStop(0, '#fff');
    }

    ctx.beginPath();
    ctx.lineWidth = 3;
    
    // Draw curve
    for (let x = 0; x < width; x += 2) {
        const freq = xToFreq(x);
        const db = getMagResponse(freq);
        const y = dbToY(db);
        
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
    }
    
    // Stroke the curve
    ctx.strokeStyle = '#fff';
    ctx.stroke();

    // Fill area below
    ctx.lineTo(width, height);
    ctx.lineTo(0, height);
    ctx.closePath();

    ctx.save();
    ctx.globalAlpha = 0.2;
    ctx.fillStyle = gradient;
    ctx.fill();
    ctx.restore();
}

function drawHandles() {
    filters.forEach(f => {
        const x = freqToX(f.node.frequency.value);
        const y = dbToY(f.node.gain.value);
        
        ctx.beginPath();
        ctx.arc(x, y, 6, 0, 2 * Math.PI);
        ctx.fillStyle = f.color;
        ctx.fill();
        ctx.strokeStyle = '#fff';
        ctx.lineWidth = 2;
        ctx.stroke();
        
        // Show info if hovered or dragging
        if (f === draggingFilter || f === hoveredFilter) {
            // Highlight ring
            ctx.beginPath();
            ctx.arc(x, y, 10, 0, 2 * Math.PI);
            ctx.strokeStyle = f.color;
            ctx.lineWidth = 2;
            ctx.stroke();

            ctx.fillStyle = '#fff';
            ctx.font = '12px sans-serif';
            const freqTxt = f.node.frequency.value < 1000 
                ? Math.round(f.node.frequency.value) + 'Hz' 
                : (f.node.frequency.value/1000).toFixed(2) + 'kHz';
            const gainTxt = f.node.gain.value.toFixed(1) + 'dB';
            const qTxt = 'Q:' + f.node.Q.value.toFixed(2);
            
            ctx.fillText(`${freqTxt}, ${gainTxt}, ${qTxt}`, x + 15, y - 15);
        }
    });
}

function loop() {
    ctx.clearRect(0, 0, width, height);
    drawGrid();
    drawSpectrum();
    drawResponseCurve();
    drawHandles();

    if (isPlaying && audioBuffer) {
        const current = audioCtx.currentTime - startTime;
        if (current <= audioBuffer.duration) {
            progressBar.value = current;
            currentTimeEl.textContent = formatTime(current);
        }
    }

    requestAnimationFrame(loop);
}
loop();

// --- Interaction ---

function getFilterAt(x, y) {
    // Find filter handle near x, y
    for (let f of filters) {
        const fx = freqToX(f.node.frequency.value);
        const fy = dbToY(f.node.gain.value);
        const dist = Math.sqrt((x - fx)**2 + (y - fy)**2);
        if (dist < 10) return f;
    }
    return null;
}

canvas.addEventListener('mousedown', (e) => {
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    
    const filter = getFilterAt(x, y);
    if (filter) {
        draggingFilter = filter;
    }
});

canvas.addEventListener('dblclick', (e) => {
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    
    const filter = getFilterAt(x, y);
    if (!filter) {
        addFilter(x, y);
    }
});

canvas.addEventListener('mousemove', (e) => {
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    
    hoveredFilter = getFilterAt(x, y);
    canvas.style.cursor = hoveredFilter ? 'pointer' : 'default';

    if (draggingFilter) {
        // Update filter
        const freq = xToFreq(x);
        const gain = yToDb(y);
        
        // Clamp
        draggingFilter.node.frequency.value = Math.max(MIN_FREQ, Math.min(MAX_FREQ, freq));
        draggingFilter.node.gain.value = Math.max(MIN_DB, Math.min(MAX_DB, gain));
    }
});

window.addEventListener('mouseup', () => {
    draggingFilter = null;
});

canvas.addEventListener('wheel', (e) => {
    if (hoveredFilter) {
        e.preventDefault();
        // Adjust Q
        // Scroll up (negative delta) -> Increase Q (narrower)
        // Scroll down -> Decrease Q (wider)
        const delta = e.deltaY * -0.001;
        let newQ = hoveredFilter.node.Q.value + delta * hoveredFilter.node.Q.value; // Proportional change
        newQ = Math.max(0.1, Math.min(20, newQ));
        hoveredFilter.node.Q.value = newQ;
    }
}, { passive: false });

canvas.addEventListener('contextmenu', (e) => {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    
    const filter = getFilterAt(x, y);
    if (filter) {
        removeFilter(filter);
    }
});

// --- Export ---

exportBtn.addEventListener('click', async () => {
    if (!audioBuffer) return;
    statusDiv.textContent = 'Rendering...';
    
    // Create Offline Context
    const offlineCtx = new OfflineAudioContext(
        audioBuffer.numberOfChannels,
        audioBuffer.length,
        audioBuffer.sampleRate
    );
    
    // Recreate graph in offline context
    const offlineSource = offlineCtx.createBufferSource();
    offlineSource.buffer = audioBuffer;
    
    let lastNode = offlineSource;
    
    // Recreate filters
    filters.forEach(f => {
        const offFilter = offlineCtx.createBiquadFilter();
        offFilter.type = f.node.type;
        offFilter.frequency.value = f.node.frequency.value;
        offFilter.gain.value = f.node.gain.value;
        offFilter.Q.value = f.node.Q.value;
        
        lastNode.connect(offFilter);
        lastNode = offFilter;
    });
    
    lastNode.connect(offlineCtx.destination);
    offlineSource.start(0);
    
    const renderedBuffer = await offlineCtx.startRendering();
    statusDiv.textContent = 'Encoding WAV...';
    
    // Convert to WAV
    const wavBlob = audioBufferToWav(renderedBuffer, { float32: false });
    
    // Download
    const url = URL.createObjectURL(wavBlob);
    const a = document.createElement('a');
    a.style.display = 'none';
    a.href = url;
    a.download = 'processed_audio.wav';
    document.body.appendChild(a);
    a.click();
    
    setTimeout(() => {
        document.body.removeChild(a);
        window.URL.revokeObjectURL(url);
        statusDiv.textContent = 'Export Complete';
    }, 100);
});
