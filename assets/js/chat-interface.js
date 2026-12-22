/**
 * TutorMind Chat Interface - Enhanced Features
 * Includes: Dark mode, mobile sidebar, voice input, auto-resize, and more
 */

class TutorMindChat {
    constructor() {
        // Use same localStorage key as settings.js for consistency
        this.darkMode = localStorage.getItem('tutormind-theme') === 'dark' || document.body.classList.contains('dark-mode');
        this.sidebarCollapsed = TutorMindChat.isMobile();
        this.voiceRecognition = null;

        this.init();
    }

    static isMobile() {
        return window.matchMedia('(max-width: 768px)').matches;
    }

    init() {
        console.log('🧠 TutorMind Chat initialized');

        // Don't apply theme here - let settings.js handle it from database
        // Just sync our internal state with whatever is already applied
        this.darkMode = document.body.classList.contains('dark-mode');
        this.updateDarkModeIcon();

        this.setupEventListeners();
        this.initializeFeatures();
        this.setupMobileHandling();
        this.setupCognitiveLevelSelector();
        this.setupMobileNavSelector();
        this.setupMobileHeaderAndSheets();
        this.setupDesktopLevelDropdown();
    }

    /* ==================== SETUP ==================== */
    setupEventListeners() {
        // Dark mode toggle
        const darkModeBtn = document.getElementById('dark-mode-toggle');
        if (darkModeBtn) {
            darkModeBtn.addEventListener('click', () => this.toggleDarkMode());
        }

        // Sidebar toggle (mobile)
        const sidebarToggle = document.getElementById('sidebar-toggle');
        if (sidebarToggle) {
            sidebarToggle.addEventListener('click', () => this.toggleSidebar());
        }

        // Auto-resize textarea
        const textarea = document.querySelector('.input-box textarea');
        if (textarea) {
            textarea.addEventListener('input', () => this.autoResizeTextarea(textarea));
            // Note: Enter-to-send and send button click are handled by tutor_mysql.js
            // to ensure proper markdown/code rendering via the server pipeline.
        }

        // Voice input
        const voiceBtn = document.querySelector('[data-action="voice"]');
        if (voiceBtn) {
            voiceBtn.addEventListener('click', () => this.startVoiceInput());
        }

        // Image upload
        const imageBtn = document.querySelector('[data-action="image"]');
        if (imageBtn) {
            imageBtn.addEventListener('click', () => this.handleImageUpload());
        }

        // Copy code buttons
        document.querySelectorAll('.copy-code-btn').forEach(btn => {
            btn.addEventListener('click', (e) => this.copyCode(e.target));
        });

        // Note: new-chat button is handled by tutor_mysql.js (a proper SPA-style
        // reset via history.pushState) — this file used to also bind it via
        // startNewChat(), which did a full `window.location.href` navigation.
        // Both fired on every click, so the AJAX reset ran and was then stomped
        // by a real page reload. Removed here; see the same pattern already
        // noted above for the send button.
    }

    setupMobileHandling() {
        // Close sidebar when clicking outside on mobile
        if (TutorMindChat.isMobile()) {
            document.addEventListener('click', (e) => {
                const sidebar = document.getElementById('sidebar');
                const trigger = document.getElementById('navTrigger');
                
                if (sidebar && !sidebar.contains(e.target) && !(trigger && trigger.contains(e.target)) && sidebar.classList.contains('open')) {
                    sidebar.classList.remove('open');
                    document.getElementById('mobile-sidebar-overlay')?.classList.add('hidden');
                }
            });
        }

        // Handle window resize
        window.addEventListener('resize', () => {
            if (!TutorMindChat.isMobile()) {
                const sidebar = document.querySelector('.chat-sidebar');
                if (sidebar) {
                    sidebar.classList.remove('collapsed');
                    this.sidebarCollapsed = false;
                }
            }
        });
    }

    setupCognitiveLevelSelector() {
        const trigger = document.getElementById('levelTrigger');
        const selector = document.getElementById('mobileLevelSelector');
        const nativeSelect = document.getElementById('learningLevel');
        
        if (!trigger || !selector || !nativeSelect) return;

        console.log('🎯 Setting up Cognitive Level Selector');

        // Toggle drawer
        trigger.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            selector.classList.toggle('expanded');
        });

        // Close drawer on outside click
        document.addEventListener('click', (e) => {
            if (selector.classList.contains('expanded') && !selector.contains(e.target)) {
                selector.classList.remove('expanded');
            }
        });

        // Level selection
        const options = document.querySelectorAll('.level-option');
        const levelNameDisplay = document.getElementById('levelNameDisplay');
        
        options.forEach(opt => {
            // Mouse/Touch feedback for name
            const updateLabel = () => {
                if (levelNameDisplay) {
                    levelNameDisplay.textContent = opt.dataset.name;
                    // Apply color based on the option's value
                    selector.setAttribute('data-value', opt.dataset.value);
                }
            };

            opt.addEventListener('mouseenter', updateLabel);
            opt.addEventListener('touchstart', updateLabel, {passive: true});

            opt.addEventListener('click', (e) => {
                e.preventDefault();
                const val = opt.dataset.value;
                
                // Update native select
                nativeSelect.value = val;
                
                // Trigger change event for any other listeners
                nativeSelect.dispatchEvent(new Event('change'));
                
                // Update UI
                this.updateLevelUI(val);
                
                // Close drawer
                selector.classList.remove('expanded');
                
                // Haptic feedback if supported
                if (window.navigator && window.navigator.vibrate) {
                    window.navigator.vibrate(10);
                }
            });
        });

        // Reset label when closing/opening
        trigger.addEventListener('click', () => {
            if (selector.classList.contains('expanded')) {
                this.updateLevelUI(nativeSelect.value);
            }
        });

        // Initialize UI based on current select value
        this.updateLevelUI(nativeSelect.value);
    }

    setupMobileNavSelector() {
        const trigger = document.getElementById('navTrigger');
        if (!trigger) return; // HTML removed — graceful no-op
        const selector = document.getElementById('mobileNavSelector');
        const options = document.querySelectorAll('.nav-option');
        const nameDisplay = document.getElementById('navNameDisplay');
        const historyBtn = document.getElementById('mobileHistoryBtn');
        const settingsBtn = document.getElementById('mobileSettingsBtn');
        const tray = document.getElementById('mobile-history-tray');
        const closeTray = document.getElementById('closeHistoryTray');
        const overlay = document.getElementById('mobile-sidebar-overlay');

        if (!trigger || !selector) return;

        // Toggle main nav
        trigger.addEventListener('click', (e) => {
            e.stopPropagation();
            selector.classList.toggle('expanded');
        });

        // Options interactivity (Tooltips)
        options.forEach(opt => {
            const updateLabel = () => {
                if (nameDisplay) nameDisplay.textContent = opt.dataset.name;
            };
            opt.addEventListener('mouseenter', updateLabel);
            opt.addEventListener('touchstart', updateLabel, {passive: true});
        });

        if (historyBtn && tray) {
            historyBtn.addEventListener('click', () => {
                tray.classList.add('open');
                if (overlay) { overlay.classList.remove('hidden'); overlay.classList.add('active'); }
                if (selector) selector.classList.remove('expanded');
            });
        }

        if (closeTray && tray) {
            const closeFn = () => {
                tray.classList.remove('open');
                if (overlay) { overlay.classList.add('hidden'); overlay.classList.remove('active'); }
            };
            closeTray.addEventListener('click', closeFn);
            if (overlay) overlay.addEventListener('click', closeFn);
        }

        // Settings Modal Trigger (reuse existing logic)
        if (settingsBtn) {
            settingsBtn.addEventListener('click', () => {
                document.getElementById('open-settings-btn')?.click();
                selector.classList.remove('expanded');
            });
        }

        // Theme Toggle Trigger
        const mobileThemeBtn = document.getElementById('mobileThemeBtn');
        if (mobileThemeBtn) {
            mobileThemeBtn.addEventListener('click', () => {
                this.toggleDarkMode();
                // Optionally keep menu open or close it? 
                // Usually better to close to show the effect.
                selector.classList.remove('expanded');
            });
        }

        // Global Close
        document.addEventListener('click', (e) => {
            if (selector.classList.contains('expanded') && !selector.contains(e.target)) {
                selector.classList.remove('expanded');
            }
        });
    }

    setupDesktopLevelDropdown() {
        const wrapper  = document.getElementById('desktopLevelDropdown');
        const trigger  = document.getElementById('desktopLevelTrigger');
        const menu     = document.getElementById('desktopLevelMenu');
        const label    = document.getElementById('desktopLevelLabel');
        const nativeSel = document.getElementById('learningLevel');
        const items    = document.querySelectorAll('.desktop-level-item');

        if (!wrapper || !trigger || !menu) return;

        const open  = () => { menu.classList.remove('hidden'); wrapper.classList.add('open'); trigger.setAttribute('aria-expanded', 'true'); };
        const close = () => { menu.classList.add('hidden');    wrapper.classList.remove('open'); trigger.setAttribute('aria-expanded', 'false'); };

        // Toggle on trigger click
        trigger.addEventListener('click', (e) => {
            e.stopPropagation();
            menu.classList.contains('hidden') ? open() : close();
        });

        // Select an item
        items.forEach(item => {
            item.addEventListener('click', () => {
                const val = item.dataset.value;

                // Update native select for form submission
                if (nativeSel) { nativeSel.value = val; nativeSel.dispatchEvent(new Event('change')); }

                // Update trigger label
                if (label) label.textContent = val;

                // Mark active
                items.forEach(i => i.classList.remove('active'));
                item.classList.add('active');

                // Also update mobile selector state if present
                this.updateLevelUI(val);

                close();
            });
        });

        // Close on outside click
        document.addEventListener('click', (e) => {
            if (!wrapper.contains(e.target)) close();
        });

        // Keyboard accessibility
        trigger.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') close();
        });

        // Sync initial state with the native select
        const initialVal = nativeSel?.value || 'Understand';
        if (label) label.textContent = initialVal;
        items.forEach(i => i.classList.toggle('active', i.dataset.value === initialVal));
    }

    updateLevelUI(level) {
        const selector = document.getElementById('mobileLevelSelector');
        const options = document.querySelectorAll('.level-option');
        const levelNameDisplay = document.getElementById('levelNameDisplay');
        
        if (!selector) return;

        // Update active class on options
        options.forEach(opt => {
            const isActive = opt.dataset.value === level;
            opt.classList.toggle('active', isActive);
            if (isActive && levelNameDisplay) {
                levelNameDisplay.textContent = opt.dataset.name;
            }
        });

        // Update the container attribute for CSS coloring (glows)
        selector.setAttribute('data-value', level);
        
        console.log(`🧠 UI updated to level: ${level}`);
    }

    initializeFeatures() {
        // Scroll to bottom on load
        this.scrollToBottom();

        // Initialize syntax highlighting if messages exist
        if (typeof hljs !== 'undefined') {
            // tm-* blocks (assets/js/tm-widgets.js) are interactive widget markup,
            // not real code — tutor_mysql.js's own DOMContentLoaded handler swaps
            // them into widgets before this runs, but only after an awaited
            // settings fetch, so this handler (registered second, but not gated
            // on that await) can still reach them first. Skip them so hljs
            // doesn't warn about a nonexistent "tm-task"/"tm-check" language.
            document.querySelectorAll('pre code:not([class*="language-tm-"])').forEach((block) => {
                hljs.highlightElement(block);
            });
        }

        // Initialize MathJax if available
        if (typeof MathJax !== 'undefined') {
            MathJax.typesetPromise?.();
        }
    }

    /* ==================== DARK MODE ==================== */
    toggleDarkMode() {
        this.darkMode = !this.darkMode;
        document.body.classList.toggle('dark-mode', this.darkMode);
        localStorage.setItem('tutormind-theme', this.darkMode ? 'dark' : 'light');

        // Update header button icon
        this.updateDarkModeIcon();

        // Sync with sidebar checkbox toggle
        const sidebarToggle = document.getElementById('darkModeToggle');
        if (sidebarToggle) {
            sidebarToggle.checked = this.darkMode;
        }

        // Sync with profile sheet dark mode toggle
        const profileDarkToggle = document.getElementById('profileSheetDarkMode');
        if (profileDarkToggle) profileDarkToggle.checked = this.darkMode;

        // Save to database via settings manager if available
        if (window.settingsManager) {
            window.settingsManager.debouncedSave({ dark_mode: this.darkMode });
        }

        console.log(`🌓 Dark mode: ${this.darkMode ? 'enabled' : 'disabled'}`);
    }

    updateDarkModeIcon() {
        // Icon removed
    }

    /* ==================== MOBILE HEADER, TRAY & PROFILE SHEET ==================== */
    setupMobileHeaderAndSheets() {
        const menuBtn         = document.getElementById('mobileMenuBtn');
        const newChatBtn      = document.getElementById('mobileNewChatBtn');
        const tray            = document.getElementById('mobile-history-tray');
        const closeTray       = document.getElementById('closeHistoryTray');
        const trayAccount     = document.getElementById('trayAccountBtn');
        const profileSheet    = document.getElementById('mobile-profile-sheet');
        const closeProfile    = document.getElementById('closeProfileSheet');
        const profileSettings = document.getElementById('profileSheetSettings');
        const overlay         = document.getElementById('mobile-sidebar-overlay');
        const desktopNewChat  = document.getElementById('newChatBtn');

        if (!tray && !profileSheet) return; // Not on the chat page

        let activeOpener = null;

        const showOverlay = () => {
            if (!overlay) return;
            overlay.classList.remove('hidden');
            overlay.classList.add('active');
        };
        const hideOverlay = () => {
            if (!overlay) return;
            overlay.classList.add('hidden');
            overlay.classList.remove('active');
        };
        const openSheet = (sheet, opener) => {
            if (!sheet) return;
            tray?.classList.remove('open');
            profileSheet?.classList.remove('open');
            sheet.classList.add('open');
            activeOpener = opener || null;
            showOverlay();
        };
        const closeSheets = (restoreFocus) => {
            const hadOpen = !!((tray && tray.classList.contains('open')) ||
                               (profileSheet && profileSheet.classList.contains('open')));
            tray?.classList.remove('open');
            profileSheet?.classList.remove('open');
            hideOverlay();
            const target = activeOpener;
            activeOpener = null;
            if (restoreFocus && hadOpen && target && document.contains(target) && target.getClientRects().length) {
                target.focus({ preventScroll: true });
            }
        };

        // --- Phone nav: History opens the history tray ---
        if (menuBtn && tray) {
            menuBtn.addEventListener('click', () => {
                if (tray.classList.contains('open')) {
                    closeSheets(true);
                } else {
                    openSheet(tray, menuBtn);
                }
            });
        }

        // --- Phone nav: New is the same in-place reset as #newChatBtn ---
        if (newChatBtn) {
            newChatBtn.addEventListener('click', () => {
                closeSheets(false);
                if (desktopNewChat) desktopNewChat.click();
                window.scrollTo(0, 0);
            });
        }

        // --- Close history tray ---
        if (closeTray && tray) {
            closeTray.addEventListener('click', () => closeSheets(true));
        }

        // --- Tray account row: opens the profile sheet ---
        if (trayAccount && profileSheet) {
            trayAccount.addEventListener('click', () => {
                const returnTo = activeOpener || menuBtn || trayAccount;
                openSheet(profileSheet, returnTo);
            });
        }

        // --- Close profile sheet ---
        if (closeProfile && profileSheet) {
            closeProfile.addEventListener('click', () => closeSheets(true));
        }

        // --- Phone nav: Profile opens the account sheet ---
        const profileBtn = document.getElementById('mobileProfileBtn');
        if (profileBtn && profileSheet) {
            profileBtn.addEventListener('click', () => openSheet(profileSheet, profileBtn));
        }

        // --- Settings: in the phone nav and as a row in the profile sheet ---
        [profileSettings, document.getElementById('mobileSettingsBtn')].forEach((btn) => {
            btn?.addEventListener('click', () => {
                closeSheets(false);
                if (window.settingsManager && typeof window.settingsManager.open === 'function') {
                    window.settingsManager.open();
                } else {
                    document.getElementById('open-settings-btn')?.click();
                }
            });
        });

        // --- Profile sheet dark mode toggle ---
        const profileDarkToggle = document.getElementById('profileSheetDarkMode');
        if (profileDarkToggle) {
            profileDarkToggle.checked = this.darkMode;
            profileDarkToggle.addEventListener('change', () => {
                if (profileDarkToggle.checked !== this.darkMode) {
                    this.toggleDarkMode();
                }
            });
        }

        // --- Unified overlay close (closes both sheets) ---
        if (overlay) {
            overlay.addEventListener('click', () => closeSheets(true));
        }

        // --- Escape closes the open sheet and returns focus ---
        document.addEventListener('keydown', (e) => {
            if (e.key !== 'Escape') return;
            const openSheetEl = document.querySelector('#mobile-history-tray.open, #mobile-profile-sheet.open');
            if (!openSheetEl) return;
            e.preventDefault();
            closeSheets(true);
        });
    }

    /* ==================== SIDEBAR ==================== */
    toggleSidebar() {
        const sidebar = document.querySelector('.chat-sidebar');
        if (sidebar) {
            this.sidebarCollapsed = !this.sidebarCollapsed;
            sidebar.classList.toggle('collapsed');
            
            console.log(`📱 Sidebar: ${this.sidebarCollapsed ? 'collapsed' : 'expanded'}`);
        }
    }

    /* ==================== MESSAGE HANDLING ==================== */
    async sendMessage() {
        const textarea = document.querySelector('.input-box textarea');
        const message = textarea?.value.trim();
        
        if (!message) return;

        console.log('📤 Sending message:', message);

        // Add user message to UI
        this.addMessage('user', message);
        
        // Clear input
        textarea.value = '';
        this.autoResizeTextarea(textarea);

        // Show typing indicator
        this.showTypingIndicator();

        // Send to backend (integrate with existing API)
        try {
            const response = await this.sendToBackend(message);
            this.hideTypingIndicator();
            
            if (response && response.text) {
                this.addMessage('ai', response.text);
            }
        } catch (error) {
            console.error('❌ Error sending message:', error);
            this.hideTypingIndicator();
            this.addMessage('ai', 'Sorry, I encountered an error. Please try again.');
        }
    }

    addMessage(role, content) {
        const messagesContainer = document.querySelector('.chat-messages');
        if (!messagesContainer) return;

        const messageDiv = document.createElement('div');
        messageDiv.className = `message ${role}`;
        
        const avatar = role === 'user' ? '👤' : '🤖';
        
        messageDiv.innerHTML = `
            <div class="message-avatar">${avatar}</div>
            <div class="message-content">
                ${this.formatMessage(content)}
            </div>
        `;

        messagesContainer.appendChild(messageDiv);
        this.scrollToBottom();

        // Re-initialize syntax highlighting and math
        if (typeof hljs !== 'undefined') {
            // See initializeFeatures() above — skip tm-* interactive widget blocks.
            messageDiv.querySelectorAll('pre code:not([class*="language-tm-"])').forEach(block => {
                hljs.highlightElement(block);
            });
        }

        if (typeof MathJax !== 'undefined') {
            MathJax.typesetPromise?.([messageDiv]);
        }
    }

    formatMessage(content) {
        // Simple markdown-like formatting
        // In production, use your existing Parsedown or marked.js
        let formatted = content;
        
        // Bold
        formatted = formatted.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');
        
        // Inline code
        formatted = formatted.replace(/`(.*?)`/g, '<code>$1</code>');
        
        // Line breaks
        formatted = formatted.replace(/\n/g, '<br>');
        
        return `<p>${formatted}</p>`;
    }

    showTypingIndicator() {
        const messagesContainer = document.querySelector('.chat-messages');
        if (!messagesContainer) return;

        const typingDiv = document.createElement('div');
        typingDiv.className = 'message ai typing-message';
        typingDiv.id = 'typing-indicator';
        typingDiv.innerHTML = `
            <div class="message-avatar">🤖</div>
            <div class="message-content">
                <div class="typing-indicator">
                    <div class="typing-dot"></div>
                    <div class="typing-dot"></div>
                    <div class="typing-dot"></div>
                </div>
            </div>
        `;

        messagesContainer.appendChild(typingDiv);
        this.scrollToBottom();
    }

    hideTypingIndicator() {
        const indicator = document.getElementById('typing-indicator');
        if (indicator) {
            indicator.remove();
        }
    }

    async sendToBackend(message) {
        // TODO: Integrate with your existing server_mysql.php
        // This is a placeholder - replace with your actual API call
        
        // Example integration:
        // const formData = new FormData();
        // formData.append('message', message);
        // formData.append('conversation_id', this.currentConversationId);
        // 
        // const response = await fetch('includes/server_mysql.php', {
        //     method: 'POST',
        //     body: formData
        // });
        // 
        // return await response.json();

        // Mock response for demo
        return new Promise(resolve => {
            setTimeout(() => {
                resolve({
                    text: "I'm processing your message. Please integrate this with your backend API!"
                });
            }, 1500);
        });
    }

    /* ==================== VOICE INPUT ==================== */
    startVoiceInput() {
        if (!('webkitSpeechRecognition' in window) && !('SpeechRecognition' in window)) {
            TmDialog.alert({ title: 'Browser Not Supported', message: 'Voice input requires Chrome or Edge. Please switch browsers to use this feature.', type: 'warning' });
            return;
        }

        // Show voice modal
        this.showVoiceModal();

        const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
        this.voiceRecognition = new SpeechRecognition();
        this.voiceRecognition.continuous = false;
        this.voiceRecognition.interimResults = false;
        this.voiceRecognition.lang = 'en-US';

        let receivedTranscript = false;
        let hadError = false; // onerror already told the student; onend must not add "didn't catch that"

        this.voiceRecognition.onresult = (event) => {
            const transcript = event.results[0][0].transcript;
            const textarea = document.querySelector('.input-box textarea');
            if (textarea && transcript) {
                receivedTranscript = true;
                textarea.value = transcript;
                this.autoResizeTextarea(textarea);
            }
            this.hideVoiceModal();
            console.log('🎤 Voice input:', transcript);
        };

        this.voiceRecognition.onerror = (event) => {
            console.error('Voice recognition error:', event.error);
            hadError = true;
            if (event.error === 'no-speech') {
                this.showVoiceModalFeedback("Didn't catch that. Try again.");
                return;
            }
            this.hideVoiceModal();
            TmDialog.alert({ title: 'Voice Error', message: 'Voice recognition error: ' + event.error, type: 'alert' });
        };

        this.voiceRecognition.onend = () => {
            if (hadError) return;
            if (!receivedTranscript) {
                this.showVoiceModalFeedback("Didn't catch that. Try again.");
            } else {
                this.hideVoiceModal();
            }
        };

        this.voiceRecognition.start();
        console.log('🎤 Voice input started');
    }

    showVoiceModalFeedback(msg) {
        const modal = document.getElementById('voice-modal');
        if (modal) {
            const p = modal.querySelector('p');
            if (p) p.textContent = msg;
            setTimeout(() => this.hideVoiceModal(), 1800);
        } else {
            const textarea = document.querySelector('.input-box textarea');
            if (textarea && !textarea.value.trim()) {
                const old = textarea.placeholder;
                textarea.placeholder = msg;
                setTimeout(() => { if (textarea && textarea.placeholder === msg) textarea.placeholder = old; }, 3000);
            }
        }
    }

    showVoiceModal() {
        const modal = document.createElement('div');
        modal.className = 'voice-modal';
        modal.id = 'voice-modal';
        modal.innerHTML = `
            <div class="voice-modal-content">
                <div class="voice-animation">
                    <i class="fas fa-microphone"></i>
                </div>
                <h3>Listening...</h3>
                <p style="color: var(--text-secondary); margin-top: 0.5rem;">Speak now</p>
                <button class="btn-text mt-2" onclick="window.chatApp.stopVoiceInput()">Cancel</button>
            </div>
        `;
        document.body.appendChild(modal);
    }

    hideVoiceModal() {
        const modal = document.getElementById('voice-modal');
        if (modal) {
            modal.remove();
        }
    }

    stopVoiceInput() {
        if (this.voiceRecognition) {
            this.voiceRecognition.stop();
        }
        this.hideVoiceModal();
    }

    /* ==================== IMAGE UPLOAD ==================== */
    handleImageUpload() {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'image/*';
        
        input.onchange = (e) => {
            const file = e.target.files[0];
            if (file) {
                console.log('📷 Image selected:', file.name);
                
                // Preview or upload logic here
                // For now, just log
                TmDialog.alert({ title: 'Coming Soon', message: `Image upload is coming soon! You selected: ${file.name}`, type: 'info' });
            }
        };
        
        input.click();
    }

    /* ==================== CODE COPY ==================== */
    copyCode(button) {
        const codeBlock = button.closest('.code-block');
        const code = codeBlock.querySelector('pre').textContent;
        
        navigator.clipboard.writeText(code).then(() => {
            const originalText = button.innerHTML;
            button.innerHTML = '<i class="fas fa-check"></i> Copied!';
            button.classList.add('copied');
            
            setTimeout(() => {
                button.innerHTML = originalText;
                button.classList.remove('copied');
            }, 2000);
            
            console.log('📋 Code copied to clipboard');
        }).catch(err => {
            console.error('Failed to copy code:', err);
            TmDialog.alert({ title: 'Copy Failed', message: 'Could not copy code to clipboard. Please copy manually.', type: 'alert' });
        });
    }

    /* ==================== UTILITIES ==================== */
    autoResizeTextarea(textarea) {
        textarea.style.height = 'auto';
        textarea.style.height = textarea.scrollHeight + 'px';
    }

    scrollToBottom() {
        const messagesContainer = document.querySelector('.chat-messages');
        if (messagesContainer) {
            // Only auto-scroll if user is near the bottom (not reading earlier messages)
            const distanceFromBottom = messagesContainer.scrollHeight - messagesContainer.scrollTop - messagesContainer.clientHeight;
            if (distanceFromBottom < 100) {
                messagesContainer.scrollTop = messagesContainer.scrollHeight;
            }
        }
    }

}

// Expose isMobile globally for other scripts (e.g. tutor_mysql.js)
window.isMobile = () => window.matchMedia('(max-width: 768px)').matches;

// Initialize on DOM load
document.addEventListener('DOMContentLoaded', () => {
    window.chatApp = new TutorMindChat();
});

// Export for use in other scripts
if (typeof module !== 'undefined' && module.exports) {
    module.exports = TutorMindChat;
}
