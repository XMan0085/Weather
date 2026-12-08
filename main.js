import './style.css'

// Global state
let terminalClockInterval = null;
let boardDataCache = {};
let currentSelectedCity = null;
let searchRequestId = 0;
let detailRequestId = 0;
let unitSystem = localStorage.getItem('terminal_unit_system') === 'imperial' ? 'imperial' : 'metric';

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
let savedLocations = loadSavedLocations();

function loadSavedLocations() {
  try {
    const parsed = JSON.parse(localStorage.getItem('terminal_saved_locations') || '[]');
    return Array.isArray(parsed) ? parsed.filter(loc =>
      loc && Number.isFinite(Number(loc.lat)) && Number.isFinite(Number(loc.lon)) && loc.name
    ) : [];
  } catch (error) {
    console.warn('Ignoring malformed saved locations.', error);
    return [];
  }
}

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

function convertTemperature(celsius) {
  return unitSystem === 'imperial' ? Math.round((celsius * 9 / 5) + 32) : Math.round(celsius);
}

function temperatureUnit() {
  return unitSystem === 'imperial' ? 'F' : 'C';
}

function convertWind(kmh) {
  return unitSystem === 'imperial' ? Math.round(kmh * 0.621371) : Math.round(kmh);
}

function windUnit() {
  return unitSystem === 'imperial' ? 'MPH' : 'KMH';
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
    const char = str[i].replace(/[&<>"']/g, escapedChar => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#039;'
    })[escapedChar]);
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
  searchInput.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      searchResults.classList.remove('active');
      searchInput.value = '';
    }
  });
  document.addEventListener('click', (e) => {
    if (!searchInput.contains(e.target) && !searchResults.contains(e.target)) {
      searchResults.classList.remove('active');
    }
  });

  closePanelBtn.addEventListener('click', () => {
    detailsPanel.classList.add('hidden');
  });

  bookmarkBtn.addEventListener('click', toggleBookmark);

  const unitToggle = document.getElementById('unit-toggle');
  const refreshBoard = document.getElementById('refresh-board');
  updateUnitButton(unitToggle);
  unitToggle.addEventListener('click', () => {
    unitSystem = unitSystem === 'metric' ? 'imperial' : 'metric';
    localStorage.setItem('terminal_unit_system', unitSystem);
    updateUnitButton(unitToggle);
    refreshBoardData();
  });
  refreshBoard.addEventListener('click', refreshBoardData);
}

function updateUnitButton(button) {
  button.textContent = unitSystem === 'metric' ? '°C / KMH' : '°F / MPH';
}

function refreshBoardData() {
  refreshBoard();
  if (currentSelectedCity && !detailsPanel.classList.contains('hidden')) {
    openDetailsPanel(currentSelectedCity);
  }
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
    const [weatherResult, aqiResult] = await Promise.allSettled([
      fetch(`${WEATHER_API}?latitude=${loc.lat}&longitude=${loc.lon}&current=temperature_2m,apparent_temperature,weather_code,wind_speed_10m,relative_humidity_2m&daily=precipitation_probability_max&timezone=${loc.tz === 'auto' ? 'auto' : encodeURIComponent(loc.tz)}`),
      fetch(`${AQI_API}?latitude=${loc.lat}&longitude=${loc.lon}&current=us_aqi`)
    ]);
    const weatherRes = weatherResult.status === 'fulfilled' ? weatherResult.value : null;
    if (!weatherRes || !weatherRes.ok) {
      throw new Error('API Rate Limit or Network Error');
    }
    
    const weatherData = await weatherRes.json();
    const aqiRes = aqiResult.status === 'fulfilled' ? aqiResult.value : null;
    let aqi = { text: 'N/A', class: '' };
    if (aqiRes && aqiRes.ok) {
      const aqiData = await aqiRes.json();
      aqi = aqiData.current ? getAQIStatusShort(aqiData.current.us_aqi) : aqi;
    }
    
    const temp = convertTemperature(weatherData.current.temperature_2m);
    const feels = convertTemperature(weatherData.current.apparent_temperature);
    const cond = getWeatherConditionShort(weatherData.current.weather_code);
    const wind = convertWind(weatherData.current.wind_speed_10m);
    const humid = Math.round(weatherData.current.relative_humidity_2m);
    const precip = weatherData.daily && weatherData.daily.precipitation_probability_max ? weatherData.daily.precipitation_probability_max[0] : 0;
    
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
      <div class="col-temp">${createFlapWord(`${temp}${temperatureUnit()}`, 4)}</div>
      <div class="col-feels">${createFlapWord(`${feels}${temperatureUnit()}`, 4)}</div>
      <div class="col-status">${createFlapWord(cond, 12)}</div>
      <div class="col-precip">${createFlapWord(`${precip}%`, 4)}</div>
      <div class="col-wind">${createFlapWord(`${wind} ${windUnit()}`, 7)}</div>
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
  const requestId = ++detailRequestId;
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
    if (requestId !== detailRequestId) return;
    
    // Top
    document.getElementById('detail-temp').textContent = `${convertTemperature(data.current.temperature_2m)}°${temperatureUnit()}`;
    document.getElementById('detail-feels').textContent = `${convertTemperature(data.current.apparent_temperature)}°${temperatureUnit()}`;
    document.getElementById('detail-wind').textContent = `${convertWind(data.current.wind_speed_10m)} ${windUnit()}`;
    document.getElementById('detail-humidity').textContent = `${data.current.relative_humidity_2m}%`;
    const visibilityKm = Number(data.current.visibility) / 1000;
    document.getElementById('detail-vis').textContent = unitSystem === 'imperial'
      ? `${(visibilityKm * 0.621371).toFixed(1)} MI`
      : `${visibilityKm.toFixed(1)} KM`;

    // Hourly (Next 12 hours)
    const hourlyCont = document.getElementById('detail-hourly');
    hourlyCont.innerHTML = '';
    const nowStr = data.current.time;
    let sIdx = data.hourly.time.findIndex(t => t >= nowStr);
    if (sIdx === -1) sIdx = 0;

    for (let i = sIdx; i < sIdx + 12; i++) {
      if (i >= data.hourly.time.length) break;
      const timeStr = i === sIdx ? 'NOW' : data.hourly.time[i].slice(11, 16);
      const c = getWeatherConditionShort(data.hourly.weather_code[i]);
      
      hourlyCont.innerHTML += `
        <div class="forecast-item">
          <span class="fc-time">${timeStr}</span>
          <span class="fc-temp">${convertTemperature(data.hourly.temperature_2m[i])}°${temperatureUnit()}</span>
          <span class="fc-desc">${c}</span>
        </div>
      `;
    }

    // Daily (7 days)
    const dailyCont = document.getElementById('detail-daily');
    dailyCont.innerHTML = '';
    const days = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
    for (let i = 0; i < 7; i++) {
      const d = new Date(`${data.daily.time[i]}T12:00:00`);
      const dName = i === 0 ? 'TODAY' : i === 1 ? 'TMRW' : days[d.getDay()];
      const c = getWeatherConditionShort(data.daily.weather_code[i]);
      
      dailyCont.innerHTML += `
        <div class="forecast-item">
          <span class="fc-time">${dName}</span>
          <span class="fc-temp">${convertTemperature(data.daily.temperature_2m_max[i])}°${temperatureUnit()}</span>
          <span class="fc-desc">${c}</span>
        </div>
      `;
    }
  } catch(e) {
    if (requestId !== detailRequestId) return;
    document.getElementById('detail-hourly').innerHTML = 'SYSTEM ERROR - UNABLE TO FETCH DATAFILE';
    document.getElementById('detail-daily').innerHTML = '';
  }
}

// Search Logic
async function handleSearch(e) {
  const query = e.target.value.trim().toUpperCase();
  const requestId = ++searchRequestId;
  if (query.length < 2) {
    searchResults.classList.remove('active');
    return;
  }
  
  try {
    const res = await fetch(`${GEOCODING_API}?name=${encodeURIComponent(query)}&count=50&language=en&format=json`);
    if (!res.ok) throw new Error('Location search unavailable');
    const data = await res.json();
    if (requestId !== searchRequestId) return;
    
    if (data.results && data.results.length > 0) {
      searchResults.innerHTML = '';
      data.results.forEach(city => {
        const item = document.createElement('div');
        item.className = 'search-result-item';
        item.setAttribute('role', 'button');
        item.setAttribute('tabindex', '0');
        
        // Include admin1 (e.g. state or province) if available to help identify cities
        let locationName = city.name;
        if (city.admin1) locationName += `, ${city.admin1}`;
        if (city.country) locationName += `, ${city.country}`;
        
        item.textContent = `> ${locationName.toUpperCase()}`;
        
        const selectLocation = () => {
          const loc = { lat: city.latitude, lon: city.longitude, name: city.name.toUpperCase(), country: (city.country || '').toUpperCase(), tz: city.timezone || 'auto' };
          
          // Autosave logic
          const isSaved = savedLocations.find(s =>
            Math.abs(Number(s.lat) - loc.lat) < 0.01 && Math.abs(Number(s.lon) - loc.lon) < 0.01
          );
          if (!isSaved) {
            savedLocations.push(loc);
            saveBookmarks();
            refreshBoard();
          }

          openDetailsPanel(loc);
          searchResults.classList.remove('active');
          searchInput.value = '';
        };
        item.addEventListener('click', selectLocation);
        item.addEventListener('keydown', event => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            selectLocation();
          }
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
    if (requestId === searchRequestId) {
      searchResults.innerHTML = '<div class="search-result-item">SEARCH UNAVAILABLE</div>';
      searchResults.classList.add('active');
    }
  }
}

// Bookmarks
function toggleBookmark() {
  if (!currentSelectedCity) return;
  const isSaved = savedLocations.find(s =>
    Math.abs(Number(s.lat) - currentSelectedCity.lat) < 0.01 &&
    Math.abs(Number(s.lon) - currentSelectedCity.lon) < 0.01
  );
  if (isSaved) {
    savedLocations = savedLocations.filter(s =>
      !(Math.abs(Number(s.lat) - currentSelectedCity.lat) < 0.01 &&
        Math.abs(Number(s.lon) - currentSelectedCity.lon) < 0.01)
    );
  } else {
    savedLocations.push(currentSelectedCity);
  }
  saveBookmarks();
  updateBookmarkBtnState();
  refreshBoard();
}

function updateBookmarkBtnState() {
  if (!currentSelectedCity) return;
  const isSaved = savedLocations.find(s =>
    Math.abs(Number(s.lat) - currentSelectedCity.lat) < 0.01 &&
    Math.abs(Number(s.lon) - currentSelectedCity.lon) < 0.01
  );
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
