import React, { useState, useEffect, useRef, useCallback } from 'react';
// Import Label from recharts
import { LineChart, Line, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer, Label } from 'recharts';
import { Zap, Shield, AlertTriangle, Wrench, Eraser, Clock } from 'lucide-react';

// --- Configuration Constants ---
// 1 ft = 0.0003048 km
// K = °C + 273.15

const BITE_RULES = [
    // Engine Temp Stuck at 980°C -> 1253.15 K
    {
        sensor: 'engineTemp',
        check: (val) => val === 1253.15,
        code: 'ETEMP_STUCK_HIGH',
        desc: 'Engine Temp Sensor Stuck at High Value',
        rec: 'Inspect EGT sensor for hardware failure. Replace if necessary.'
    },
    // Engine Temp Drift > 950°C (1223.15 K)
    {
        sensor: 'engineTemp',
        // UPDATED: Removed the upper bound (&& val < 1253.15) to catch persistent drift
        check: (val) => val > 1223.15,
        code: 'ETEMP_OOR_HIGH',
        desc: 'Engine Temp Exceeds Max Limit (Drift)',
        rec: 'Monitor EGT sensor for calibration issues or intermittent faults.'
    },
    // NEW: Engine Temp Drift Low < 850°C (1123.15 K)
    {
        sensor: 'engineTemp',
        check: (val) => val < 1123.15, // val < 850°C
        code: 'ETEMP_OOR_LOW',
        desc: 'Engine Temp Below Min Limit',
        rec: 'Check EGT sensor and connections.'
    },
    {
        sensor: 'airspeed',
        check: (val) => val < 200 || val > 400,
        code: 'ASPD_UNREL',
        desc: 'Airspeed Unreliable',
        rec: 'Check pitot-static system for blockage.'
    },
    // Altitude limits: 1000 ft (0.3048 km) to 45000 ft (13.716 km)
    {
        sensor: 'altitude',
        check: (val) => val < 0.3048 || val > 13.716,
        code: 'ALT_OOR',
        desc: 'Altitude Out of Range',
        rec: 'Check air data computer.'
    }
];

const FAULT_EFFECTS = {
    engineTemp: {
        drift_high: (val) => val + 15.0, // 15 C drift is same as 15 K drift
        stuck: () => 1253.15, // Stuck at 980°C -> 1253.15 K
    },
    altitude: {
        erratic: (val) => val + (Math.random() - 0.5) * 15.24 // Fluctuation of 50,000 ft -> 15.24 km
    },
    airspeed: {
        drift_low: (val) => val - 50,
    }
};

const MAX_HISTORY_POINTS = 100;
const SIMULATION_INTERVAL = 400; // ms

// --- Sub-Components ---

const StatusIndicator = ({ status }) => {
    const isNominal = status === 'NOMINAL';
    const bgColor = isNominal ? 'bg-green-500' : 'bg-red-500';
    const Icon = isNominal ? Shield : AlertTriangle;

    return (
        <div className={`flex items-center justify-center p-4 rounded-lg text-white ${bgColor} transition-colors duration-300`}>
            <Icon size={32} className="mr-3" />
            <div className="text-left">
                <p className="text-sm font-semibold">SYSTEM STATUS</p>
                <p className="text-2xl font-bold tracking-wider">{status}</p>
            </div>
        </div>
    );
};

const SensorReadout = ({ label, value, unit, icon: Icon }) => (
    <div className="bg-gray-700/50 p-4 rounded-lg flex items-center">
        <Icon className="text-cyan-400 mr-4" size={28} />
        <div>
            <p className="text-xs text-gray-400 uppercase tracking-wider">{label}</p>
            <p className="text-2xl font-mono font-bold text-white">
                {value.toFixed(2)} {/* Increased precision for km */}
                <span className="text-lg text-gray-300"> {unit}</span> {/* Added space */}
            </p>
        </div>
    </div>
);

const BiteLog = ({ logEntries }) => (
    <div className="bg-gray-900/70 p-4 rounded-lg h-full flex flex-col">
        <h3 className="text-lg font-semibold text-white mb-2 flex items-center"><Wrench size={18} className="mr-2 text-cyan-400" />BITE Log & Recommendations</h3>
        <div className="flex-grow overflow-y-auto pr-2 custom-scrollbar">
            {logEntries.length === 0 ? (
                <div className="flex items-center justify-center h-full text-gray-500">
                    <p>No faults detected.</p>
                </div>
            ) : (
                [...logEntries].reverse().map((entry) => (
                    <div key={entry.id} className="bg-gray-800 p-3 rounded-md mb-3 border-l-4 border-red-500">
                        <p className="text-xs text-gray-400 font-mono flex items-center"><Clock size={12} className="mr-2"/>{entry.timestamp}</p>
                        <p className="font-bold text-red-400">{entry.code}: <span className="font-normal text-white">{entry.desc}</span></p>
                        <p className="text-sm text-gray-300 mt-1"><span className="font-semibold text-cyan-400">Action:</span> {entry.rec}</p>
                    </div>
                ))
            )}
        </div>
    </div>
);

const FaultInjector = ({ onInject, onClear }) => (
    <div className="bg-gray-900/70 p-4 rounded-lg">
        <h3 className="text-lg font-semibold text-white mb-3 flex items-center"><Zap size={18} className="mr-2 text-yellow-400" />Fault Injection</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <button onClick={() => onInject('engineTemp', 'drift_high')} className="fault-btn">Engine Temp Drift</button>
            <button onClick={() => onInject('engineTemp', 'stuck')} className="fault-btn">Engine Temp Stuck</button>
            <button onClick={() => onInject('altitude', 'erratic')} className="fault-btn">Altitude Erratic</button>
            <button onClick={() => onInject('airspeed', 'drift_low')} className="fault-btn">Airspeed Drift</button>
        </div>
        <button onClick={onClear} className="w-full mt-3 flex items-center justify-center bg-red-600 hover:bg-red-700 text-white font-bold py-2 px-4 rounded-md transition-colors duration-300">
            <Eraser size={16} className="mr-2" /> Clear All Faults
        </button>
    </div>
);


// --- Main Application Component ---
export default function App() {
    // Initial State: 25000 ft -> 7.62 km, 900°C -> 1173.15 K
    const [sensorData, setSensorData] = useState({ altitude: 7.62, airspeed: 300, engineTemp: 1173.15 });
    const [dataHistory, setDataHistory] = useState([]);
    const [faultLog, setFaultLog] = useState([]);
    const [systemStatus, setSystemStatus] = useState('NOMINAL');
    const [injectedFault, setInjectedFault] = useState(null);
    const lastLoggedCode = useRef(null);

    const updateSimulation = useCallback(() => {
        setSensorData(currentData => {
            let { altitude, airspeed, engineTemp } = currentData;

            // 1. Calculate the next state by applying nominal noise or injected faults
            if (injectedFault) {
                const { sensor, type } = injectedFault;
                if (FAULT_EFFECTS[sensor] && FAULT_EFFECTS[sensor][type]) {
                     const faultFunction = FAULT_EFFECTS[sensor][type];
                     if (sensor === 'altitude') altitude = faultFunction(altitude);
                     if (sensor === 'airspeed') airspeed = faultFunction(airspeed);
                     if (sensor === 'engineTemp') engineTemp = faultFunction(engineTemp);
                }
            } else {
                // Apply nominal noise if no fault is active
                altitude += (Math.random() - 0.5) * 0.006096; // 20 ft noise -> 0.006 km
                airspeed += (Math.random() - 0.5) * 2;
                engineTemp += (Math.random() - 0.5) * 1; // 1°C noise interval is same as 1 K
            }

            const newSensorData = { altitude, airspeed, engineTemp };

            // 2. Run BITE Diagnostics on the new data
            const detectedErrors = BITE_RULES.filter(rule => {
                const value = newSensorData[rule.sensor];
                return rule.check(value);
            });

            // 3. Update status and logs based on diagnostics
            if (detectedErrors.length > 0) {
                setSystemStatus('FAULT');
                const latestError = detectedErrors[0];
                if (lastLoggedCode.current !== latestError.code) {
                     setFaultLog(prevLog => [...prevLog, {
                        id: Date.now(),
                        timestamp: new Date().toLocaleTimeString('en-US', { hour12: false }),
                        ...latestError
                    }]);
                    lastLoggedCode.current = latestError.code;
                }
            } else {
                setSystemStatus('NOMINAL');
                lastLoggedCode.current = null;
            }

            // 4. Update data for chart
            setDataHistory(prevHistory => {
                const newEntry = {
                    name: new Date().toLocaleTimeString([], { second: '2-digit', minute: '2-digit' }),
                    ...newSensorData
                };
                const newHistory = [...prevHistory, newEntry];
                return newHistory.length > MAX_HISTORY_POINTS ? newHistory.slice(1) : newHistory;
            });

            return newSensorData;
        });
    }, [injectedFault]);

    useEffect(() => {
        const simulationId = setInterval(updateSimulation, SIMULATION_INTERVAL);
        return () => clearInterval(simulationId);
    }, [updateSimulation]);

    const handleInjectFault = (sensor, type) => {
        setInjectedFault({ sensor, type });
    };



    const handleClearFaults = () => {
        setInjectedFault(null);
        // Reset to new base values
        setSensorData({ altitude: 7.62, airspeed: 300, engineTemp: 1173.15 });
        setSystemStatus('NOMINAL');
        lastLoggedCode.current = null;
    };

    // Custom chart tooltip
    const CustomTooltip = ({ active, payload, label }) => {
      if (active && payload && payload.length) {
        return (
          <div className="bg-gray-800/80 backdrop-blur-sm p-3 border border-gray-600 rounded-md text-sm">
            <p className="label text-gray-300">{`Time : ${label}`}</p>
            {payload.map(pld => (
                 <p key={pld.dataKey} style={{ color: pld.color }}>
                    {/* Use .toFixed(2) for new units */}
                    {`${pld.name}: ${pld.value.toFixed(2)}`}
                 </p>
            ))}
          </div>
        );
      }
      return null;
    };


    return (
        <div className="bg-gray-900 text-gray-200 min-h-screen font-sans p-4 sm:p-6 lg:p-8">
            <style>{`
                .fault-btn {
                    background-color: #4a5568; /* gray-700 */
                    color: white;
                    font-weight: bold;
                    padding: 0.5rem 1rem;
                    border-radius: 0.375rem; /* rounded-md */
                    transition: background-color 0.3s;
                }
                .fault-btn:hover {
                    background-color: #2d3748; /* gray-800 */
                }
                .custom-scrollbar::-webkit-scrollbar { width: 8px; }
                .custom-scrollbar::-webkit-scrollbar-track { background: #1a202c; }
                .custom-scrollbar::-webkit-scrollbar-thumb { background: #4a5568; border-radius: 4px; }
                .custom-scrollbar::-webkit-scrollbar-thumb:hover { background: #718096; }
            `}</style>

            <header className="mb-6 flex flex-wrap justify-between items-center">
                <h1 className="text-3xl font-bold text-white tracking-wide">Avionics Diagnostic Monitor</h1>
                <div className="text-lg font-mono text-cyan-400">
                    {new Date().toLocaleString('en-GB')}
                </div>
            </header>

            {/* --- UPDATED: Main grid changed to 5 columns on large screens --- */}
            <main className="grid grid-cols-1 lg:grid-cols-5 gap-6">
                {/* --- UPDATED: Left/Main Column now takes 3 out of 5 columns --- */}
                <div className="lg:col-span-3 flex flex-col gap-6">
                    {/* --- Status Indicator in its own row --- */}
                    <StatusIndicator status={systemStatus} />

                    {/* --- Sensor readouts in their own grid --- */}
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                        {/* Updated SensorReadout for Altitude */}
                        <SensorReadout label="Altitude" value={sensorData.altitude} unit="km" icon={() => <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m3 16 4 4 4-4"/><path d="m7 20 0-16"/><path d="M17 4h4v4"/><path d="M17 8h4"/></svg>} />
                        <SensorReadout label="Airspeed" value={sensorData.airspeed} unit="kts" icon={() => <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 22c5.523 0 10-4.477 10-10S17.523 2 12 2 2 6.477 2 12s4.477 10 10 10z"/><path d="m14 14-4-4"/><path d="m14 10-4 4"/></svg>} />
                        {/* Updated SensorReadout for Engine Temp */}
                        <SensorReadout label="Engine Temp" value={sensorData.engineTemp} unit="K" icon={() => <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M14 4v10.54a4 4 0 1 1-4 0V4a2 2 0 0 1 4 0Z"/></svg>}/>
                    </div>

                    {/* --- CHART SECTION --- */}
                    {/* Increased vertical height */}
                    <div className="bg-gray-900/70 p-4 rounded-lg flex flex-col h-[800px]">
                        <h3 className="text-lg font-semibold text-white mb-2">Real-Time Signal Trends</h3>
                        <div className="flex flex-col gap-4 flex-grow">

                            {/* Altitude Chart */}
                            <div className="flex-grow">
                                <ResponsiveContainer width="100%" height="100%">
                                    <LineChart data={dataHistory} margin={{ top: 5, right: 20, left: 10, bottom: 20 }}>
                                        <CartesianGrid strokeDasharray="3 3" stroke="#4A5568" />
                                        <XAxis dataKey="name" stroke="#A0AEC0" tick={{ fontSize: 10 }}>
                                            {/* CORRECTED: X-axis label */}
                                            {/* <Label value="Time" position="insideBottom" offset={-10} stroke="#A0AEC0" fontSize={12} /> */}
                                        </XAxis>
                                        <YAxis stroke="#38B2AC" domain={['auto', 'auto']} tick={{ fontSize: 10 }} tickFormatter={(val) => val.toFixed(2)}>
                                            {/* CORRECTED: Y-axis label */}
                                            <Label value="Altitude km" angle={-90} position="insideLeft" style={{ textAnchor: 'middle' }} stroke="#38B2AC" fontSize={12} />
                                        </YAxis>
                                        <Tooltip content={<CustomTooltip />} />
                                        <Legend wrapperStyle={{ fontSize: '14px' }}/>
                                        {/* CORRECTED: Line name */}
                                        <Line type="monotone" dataKey="altitude" name="Time" stroke="#38B2AC" strokeWidth={2} dot={false} isAnimationActive={false} />
                                    </LineChart>
                                 </ResponsiveContainer>
                            </div>

                            {/* Airspeed Chart */}
                            <div className="flex-grow">
                                <ResponsiveContainer width="100%" height="100%">
                                    <LineChart data={dataHistory} margin={{ top: 5, right: 20, left: 10, bottom: 20 }}>
                                        <CartesianGrid strokeDasharray="3 3" stroke="#4A5568" />
                                        <XAxis dataKey="name" stroke="#A0AEC0" tick={{ fontSize: 10 }}>
                                            {/* CORRECTED: X-axis label */}
                                            {/* <Label value="Time" position="insideBottom" offset={-10} stroke="#A0AEC0" fontSize={12} /> */}
                                        </XAxis>
                                        <YAxis stroke="#D53F8C" domain={['auto', 'auto']} tick={{ fontSize: 10 }}>
                                            {/* CORRECTED: Y-axis label */}
                                            <Label value="Airspeed kts" angle={-90} position="insideLeft" style={{ textAnchor: 'middle' }} stroke="#D53F8C" fontSize={12} />
                                        </YAxis>
                                        <Tooltip content={<CustomTooltip />} />
                                        <Legend wrapperStyle={{ fontSize: '14px' }}/>
                                        {/* CORRECTED: Line name */}
                                        <Line type="monotone" dataKey="airspeed" name="time" stroke="#D53F8C" strokeWidth={2} dot={false} isAnimationActive={false} />
                                    </LineChart>
                                </ResponsiveContainer>
                            </div>

                            {/* Engine Temp Chart */}
                            <div className="flex-grow">
                                <ResponsiveContainer width="100%" height="100%">
                                    <LineChart data={dataHistory} margin={{ top: 5, right: 20, left: 10, bottom: 20 }}>
                                        <CartesianGrid strokeDasharray="3 3" stroke="#4A5568" />
                                        <XAxis dataKey="name" stroke="#A0AEC0" tick={{ fontSize: 10 }}>
                                            {/* CORRECTED: X-axis label */}
                                            {/* <Label value="Time" position="insideBottom" offset={-10} stroke="#A0AEC0" fontSize={12} /> */}
                                        </XAxis>
                                        {/* Updated Y-axis domain and label */}
                                        <YAxis stroke="#F6E05E" domain={[1100, 'auto']} tick={{ fontSize: 10 }} tickFormatter={(val) => val.toFixed(0)}>
                                            {/* CORRECTED: Y-axis label */}
                                            <Label value="Engine Temp K" angle={-90} position="insideLeft" style={{ textAnchor: 'middle' }} stroke="#F6E05E" fontSize={12} />
                                        </YAxis>
                                        <Tooltip content={<CustomTooltip />} />
                                        <Legend wrapperStyle={{ fontSize: '14px' }}/>
                                        {/* CORRECTED: Line name */}
                                        <Line type="monotone" dataKey="engineTemp" name="time" stroke="#F6E05E" strokeWidth={2} dot={false} isAnimationActive={false} />
                                    </LineChart>
                                </ResponsiveContainer>
                            </div>
                        </div>
                    </div>
                </div>

                {/* --- UPDATED: Right Column now takes 2 out of 5 columns --- */}
                <div className="lg:col-span-2 flex flex-col gap-6 h-full min-h-[600px] lg:min-h-0">
                    <FaultInjector onInject={handleInjectFault} onClear={handleClearFaults} />
                    <BiteLog logEntries={faultLog} />
                </div>
            </main>
        </div>
    );
}

