import './style.css'

// Global state
let terminalClockInterval = null;
let boardDataCache = {};
let currentSelectedCity = null;

// API Endpoints
const GEOCODING_API = 'https://geocoding-api.open-meteo.com/v1/search';
const WEATHER_API = 'https://api.open-meteo.com/v1/forecast';
const AQI_API = 'https://air-quality-api.open-meteo.com/v1/air-quality';

// Data
const defaultHubs = [
  { name: 'SYDNEY', country: 'AU', lat: -33.8678, lon: 151.2073, tz: 'Australia/Sydney' },
  { name: 'TOKYO', country: 'JP', lat: 35.6895, lon: 139.6917, tz: 'Asia/Tokyo' },
  { name: 'LONDON', country: 'UK', lat: 51.5085, lon: -0.1257, tz: 'Europe/London' },
  { name: 'NEW YORK', country: 'US', lat: 40.7143, lon: -74.006, tz: 'America/New_York' },
  { name: 'DUBAI', country: 'AE', lat: 25.2048, lon: 55.2708, tz: 'Asia/Dubai' }
];

let hasInitialized = localStorage.getItem('terminal_initialized');
let savedLocations = JSON.parse(localStorage.getItem('terminal_saved_locations')) || [];

if (!hasInitialized) {
  savedLocations = defaultHubs;
  localStorage.setItem('terminal_saved_locations', JSON.stringify(savedLocations));
  localStorage.setItem('terminal_initialized', 'true');
}

// DOM Elements
const mainClock = document.getElementById('main-clock');
const searchInput = document.getElementById('location-search');
const searchResults = document.getElementById('search-results');
const boardContainer = document.getElementById('board-container');
const detailsPanel = document.getElementById('details-panel');
const closePanelBtn = document.getElementById('close-panel');
const bookmarkBtn = document.getElementById('bookmark-btn');

// Helpers
function getWeatherConditionShort(code) {
  const codes = {
    0: 'CLEAR', 1: 'FAIR', 2: 'P CLOUDY', 3: 'OVERCAST',
    45: 'FOG', 48: 'FOG', 51: 'DRIZZLE', 53: 'DRIZZLE', 55: 'HDRIZZLE',
    61: 'RAIN', 63: 'RAIN', 65: 'HVY RAIN', 71: 'SNOW', 73: 'SNOW', 75: 'HVY SNOW',
    80: 'SHOWERS', 81: 'SHOWERS', 82: 'V SHOWERS', 95: 'STORM', 96: 'HAIL', 99: 'HVY HAIL'
  };
  return codes[code] || 'UNKNOWN';
}

function getAQIStatusShort(aqi) {
  if (aqi <= 50) return { text: 'GOOD', class: 'green' };
  if (aqi <= 100) return { text: 'MODERATE', class: '' };
  if (aqi <= 150) return { text: 'SENSITIVE', class: 'red' };
  if (aqi <= 200) return { text: 'UNHEALTHY', class: 'red' };
  return { text: 'HAZARDOUS', class: 'red' };
}

// Generate HTML for Flap Characters
function createFlapWord(text, minLength, colorClass = '') {
  text = (text || '').toString().toUpperCase();
  const length = Math.max(text.length, minLength);
  let str = text.padEnd(length, ' ');
  
  let wrapperStart = '';
  let wrapperEnd = '';
  let styleAttr = '';

  if (length > minLength) {
    // Calculate scale factor to squeeze the word into the allocated column width
    const scale = minLength / length;
    wrapperStart = `<div style="position: relative; width: 100%; height: var(--char-h); display: flex; align-items: center;">`;
    styleAttr = `style="position: absolute; left: 0; top: 50%; transform: translateY(-50%) scale(${scale}); transform-origin: left center;"`;
    wrapperEnd = `</div>`;
  }

  let html = `${wrapperStart}<div class="flap-word" ${styleAttr}>`;
  for (let i = 0; i < length; i++) {
    const char = str[i];
    if (char === ' ') {
      html += `<div class="flap-char blank"></div>`;
    } else {
      html += `<div class="flap-char ${colorClass}">${char}</div>`;
    }
  }
  html += `</div>${wrapperEnd}`;
  return html;
}

// Boot
async function init() {
  startTerminalClock();
  await refreshBoard();

  searchInput.addEventListener('input', debounce(handleSearch, 500));
  document.addEventListener('click', (e) => {
    if (!searchInput.contains(e.target) && !searchResults.contains(e.target)) {
      searchResults.classList.remove('active');
    }
  });

  closePanelBtn.addEventListener('click', () => {
    detailsPanel.classList.add('hidden');
  });

  bookmarkBtn.addEventListener('click', toggleBookmark);
}

// Terminal Clock
function startTerminalClock() {
  const update = () => {
    const now = new Date();
    mainClock.textContent = now.toLocaleTimeString('en-GB', { hour12: false });
    
    document.querySelectorAll('.board-row').forEach(row => {
      const tz = row.dataset.tz;
      if (tz) {
        const timeCol = row.querySelector('.col-time');
        if (timeCol) {
          const localTime = now.toLocaleTimeString('en-GB', {
            timeZone: tz,
            hour: '2-digit',
            minute: '2-digit',
            hour12: false
          });
          if (timeCol.dataset.currentTime !== localTime) {
            timeCol.dataset.currentTime = localTime;
            timeCol.innerHTML = createFlapWord(localTime, 5);
          }
        }
      }
    });
  };
  update();
  terminalClockInterval = setInterval(update, 1000);
}

// Board Logic
function getAllBoardLocations() {
  return savedLocations;
}

async function refreshBoard() {
  boardContainer.innerHTML = '<div class="loading-row">LOADING TERMINAL DATA...</div>';
  const locations = getAllBoardLocations();
  
  boardContainer.innerHTML = ''; // Clear loading
  
  locations.forEach((loc, index) => {
    const id = `${loc.lat}-${loc.lon}`;
    
    // Create skeleton row
    const row = document.createElement('div');
    row.className = 'board-row';
    row.id = `row-${id}`;
    
    // Pre-fill destination and empty fields
    row.innerHTML = `
      <div class="col-time">${createFlapWord('--:--', 5)}</div>
      <div class="col-dest">${createFlapWord(loc.name, 15)}</div>
      <div class="col-temp">${createFlapWord('--C', 4)}</div>
      <div class="col-feels">${createFlapWord('--C', 4)}</div>
      <div class="col-status">${createFlapWord('LOADING', 12)}</div>
      <div class="col-precip">${createFlapWord('--%', 4)}</div>
      <div class="col-wind">${createFlapWord('--- KMH', 7)}</div>
      <div class="col-humidity">${createFlapWord('--%', 4)}</div>
      <div class="col-aqi">${createFlapWord('---------', 9)}</div>
    `;
    
    // Make the entire row clickable to select the city
    row.addEventListener('click', () => openDetailsPanel(loc));
    boardContainer.appendChild(row);
    
    // Fetch data with a stagger to prevent API rate limits (429 Too Many Requests)
    setTimeout(() => {
      fetchRowData(loc, row);
    }, index * 400);
  });
}

async function fetchRowData(loc, rowElement) {
  try {
    const [weatherRes, aqiRes] = await Promise.all([
      fetch(`${WEATHER_API}?latitude=${loc.lat}&longitude=${loc.lon}&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m,relative_humidity_2m&daily=precipitation_probability_max&timezone=${loc.tz === 'auto' ? 'auto' : encodeURIComponent(loc.tz)}`),
      fetch(`${AQI_API}?latitude=${loc.lat}&longitude=${loc.lon}&current=us_aqi`)
    ]);

    if (!weatherRes.ok || !aqiRes.ok) {
      throw new Error('API Rate Limit or Network Error');
    }
    
    const weatherData = await weatherRes.json();
    const aqiData = await aqiRes.json();
    
    const temp = Math.round(weatherData.current.temperature_2m);
    const feels = Math.round(weatherData.current.apparent_temperature);
    const cond = getWeatherConditionShort(weatherData.current.weather_code);
    const wind = Math.round(weatherData.current.wind_speed_10m);
    const humid = Math.round(weatherData.current.relative_humidity_2m);
    const precip = weatherData.daily && weatherData.daily.precipitation_probability_max ? weatherData.daily.precipitation_probability_max[0] : 0;
    const aqi = aqiData.current ? getAQIStatusShort(aqiData.current.us_aqi) : {text:'N/A', class:''};
    
    const resolvedTz = weatherData.timezone || loc.tz;
    rowElement.dataset.tz = resolvedTz;

    // Local time for city
    const localTime = new Date().toLocaleTimeString('en-GB', { 
      timeZone: resolvedTz, 
      hour: '2-digit', 
      minute: '2-digit',
      hour12: false
    });

    rowElement.innerHTML = `
      <div class="col-time" data-current-time="${localTime}">${createFlapWord(localTime, 5)}</div>
      <div class="col-dest">${createFlapWord(loc.name, 15)}</div>
      <div class="col-temp">${createFlapWord(`${temp}C`, 4)}</div>
      <div class="col-feels">${createFlapWord(`${feels}C`, 4)}</div>
      <div class="col-status">${createFlapWord(cond, 12)}</div>
      <div class="col-precip">${createFlapWord(`${precip}%`, 4)}</div>
      <div class="col-wind">${createFlapWord(`${wind} KMH`, 7)}</div>
      <div class="col-humidity">${createFlapWord(`${humid}%`, 4)}</div>
      <div class="col-aqi">${createFlapWord(aqi.text, 9, aqi.class)}</div>
    `;

  } catch (err) {
    rowElement.innerHTML = `
      <div class="col-time">${createFlapWord('ERR', 5, 'red')}</div>
      <div class="col-dest">${createFlapWord(loc.name, 15)}</div>
      <div class="col-temp">${createFlapWord('ERR', 4, 'red')}</div>
      <div class="col-feels">${createFlapWord('ERR', 4, 'red')}</div>
      <div class="col-status">${createFlapWord('FAILED', 12, 'red')}</div>
      <div class="col-precip">${createFlapWord('ERR', 4, 'red')}</div>
      <div class="col-wind">${createFlapWord('ERR', 7, 'red')}</div>
      <div class="col-humidity">${createFlapWord('ERR', 4, 'red')}</div>
      <div class="col-aqi">${createFlapWord('ERR', 9, 'red')}</div>
    `;
  }
}

// Details Panel Logic
async function openDetailsPanel(loc) {
  currentSelectedCity = loc;
  detailsPanel.classList.remove('hidden');
  detailsPanel.scrollIntoView({ behavior: 'smooth' });
  
  document.getElementById('detail-city').textContent = loc.name.toUpperCase();
  document.getElementById('detail-temp').textContent = 'LOAD...';
  document.getElementById('detail-feels').textContent = '---°C';
  document.getElementById('detail-wind').textContent = '--- KM/H';
  document.getElementById('detail-humidity').textContent = '---%';
  document.getElementById('detail-vis').textContent = '--- KM';
  document.getElementById('detail-hourly').innerHTML = 'FETCHING SYSTEM DATA...';
  document.getElementById('detail-daily').innerHTML = '';
  updateBookmarkBtnState();

  try {
    const url = `${WEATHER_API}?latitude=${loc.lat}&longitude=${loc.lon}&current=temperature_2m,apparent_temperature,wind_speed_10m,relative_humidity_2m,visibility&hourly=temperature_2m,weather_code&daily=temperature_2m_max,temperature_2m_min,weather_code&timezone=${loc.tz === 'auto' ? 'auto' : encodeURIComponent(loc.tz)}&forecast_days=8`;
    const res = await fetch(url);
    if (!res.ok) throw new Error('API Rate Limit or Network Error');
    const data = await res.json();
    
    // Top
    document.getElementById('detail-temp').textContent = `${Math.round(data.current.temperature_2m)}°C`;
    document.getElementById('detail-feels').textContent = `${Math.round(data.current.apparent_temperature)}°C`;
    document.getElementById('detail-wind').textContent = `${Math.round(data.current.wind_speed_10m)} KM/H`;
    document.getElementById('detail-humidity').textContent = `${data.current.relative_humidity_2m}%`;
    document.getElementById('detail-vis').textContent = `${(data.current.visibility / 1000).toFixed(1)} KM`;

    // Hourly (Next 12 hours)
    const hourlyCont = document.getElementById('detail-hourly');
    hourlyCont.innerHTML = '';
    const nowStr = data.current.time;
    let sIdx = data.hourly.time.findIndex(t => t >= nowStr);
    if (sIdx === -1) sIdx = 0;

    for (let i = sIdx; i < sIdx + 12; i++) {
      if (i >= data.hourly.time.length) break;
      const t = new Date(data.hourly.time[i]);
      const timeStr = i === sIdx ? 'NOW' : t.toLocaleTimeString('en-GB', { hour: '2-digit', minute:'2-digit' });
      const c = getWeatherConditionShort(data.hourly.weather_code[i]);
      
      hourlyCont.innerHTML += `
        <div class="forecast-item">
          <span class="fc-time">${timeStr}</span>
          <span class="fc-temp">${Math.round(data.hourly.temperature_2m[i])}°</span>
          <span class="fc-desc">${c}</span>
        </div>
      `;
    }

    // Daily (7 days)
    const dailyCont = document.getElementById('detail-daily');
    dailyCont.innerHTML = '';
    const days = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
    for (let i = 1; i <= 7; i++) {
      const d = new Date(data.daily.time[i]);
      const dName = i === 1 ? 'TMRW' : days[d.getDay()];
      const c = getWeatherConditionShort(data.daily.weather_code[i]);
      
      dailyCont.innerHTML += `
        <div class="forecast-item">
          <span class="fc-time">${dName}</span>
          <span class="fc-temp">${Math.round(data.daily.temperature_2m_max[i])}°</span>
          <span class="fc-desc">${c}</span>
        </div>
      `;
    }
  } catch(e) {
    document.getElementById('detail-hourly').innerHTML = 'SYSTEM ERROR - UNABLE TO FETCH DATAFILE';
  }
}

// Search Logic
async function handleSearch(e) {
  const query = e.target.value.trim().toUpperCase();
  if (query.length < 2) {
    searchResults.classList.remove('active');
    return;
  }
  
  try {
    const res = await fetch(`${GEOCODING_API}?name=${encodeURIComponent(query)}&count=50&language=en&format=json`);
    const data = await res.json();
    
    if (data.results && data.results.length > 0) {
      searchResults.innerHTML = '';
      data.results.forEach(city => {
        const item = document.createElement('div');
        item.className = 'search-result-item';
        
        // Include admin1 (e.g. state or province) if available to help identify cities
        let locationName = city.name;
        if (city.admin1) locationName += `, ${city.admin1}`;
        if (city.country) locationName += `, ${city.country}`;
        
        item.textContent = `> ${locationName.toUpperCase()}`;
        
        item.addEventListener('click', () => {
          const loc = { lat: city.latitude, lon: city.longitude, name: city.name.toUpperCase(), country: (city.country || '').toUpperCase(), tz: city.timezone || 'auto' };
          
          // Autosave logic
          const isSaved = savedLocations.find(s => s.name === loc.name);
          if (!isSaved) {
            savedLocations.push(loc);
            saveBookmarks();
            refreshBoard();
          }

          openDetailsPanel(loc);
          searchResults.classList.remove('active');
          searchInput.value = '';
        });
        searchResults.appendChild(item);
      });
      searchResults.classList.add('active');
    } else {
      searchResults.innerHTML = '<div class="search-result-item">NO RECORD FOUND</div>';
      searchResults.classList.add('active');
    }
  } catch (err) {
    console.error(err);
  }
}

// Bookmarks
function toggleBookmark() {
  if (!currentSelectedCity) return;
  const isSaved = savedLocations.find(s => s.name === currentSelectedCity.name);
  if (isSaved) {
    savedLocations = savedLocations.filter(s => s.name !== currentSelectedCity.name);
  } else {
    savedLocations.push(currentSelectedCity);
  }
  saveBookmarks();
  updateBookmarkBtnState();
  refreshBoard();
}

function updateBookmarkBtnState() {
  if (!currentSelectedCity) return;
  const isSaved = savedLocations.find(s => s.name === currentSelectedCity.name);
  if (isSaved) {
    bookmarkBtn.textContent = 'REMOVE FROM BOARD';
    bookmarkBtn.classList.add('saved');
  } else {
    bookmarkBtn.textContent = 'SAVE TO BOARD';
    bookmarkBtn.classList.remove('saved');
  }
}

function saveBookmarks() {
  localStorage.setItem('terminal_saved_locations', JSON.stringify(savedLocations));
}

// Utilities
function debounce(func, wait) {
  let timeout;
  return function(...args) {
    clearTimeout(timeout);
    timeout = setTimeout(() => func(...args), wait);
  };
}

init();
