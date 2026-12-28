import DefaultTheme from 'vitepress/theme'
import { onMounted, watch, nextTick, h } from 'vue'
import { inBrowser, useRoute } from 'vitepress'
import TrailBackground from './TrailBackground.vue'
import BenchmarkDiagram from './BenchmarkDiagram.vue'
import './custom.css'

export default {
  extends: DefaultTheme,
  enhanceApp({ app, router, siteData }) {
    app.component('BenchmarkDiagram', BenchmarkDiagram)

    // WebMCP: let in-browser AI agents search and read the docs as tools
    if (inBrowser && (document.modelContext || navigator.modelContext)) {
      const ready = import('./webmcp/index.js').then(({ setupWebMcp }) => setupWebMcp({ router, siteData }))
        .catch(error => console.warn('[WebMCP] the docs tools did not load:', error))
      // The tools register once that chunk has loaded: tell the browser to wait for them.
      try {
        Promise.resolve(document.modelContext?.waitForToolsUntil?.(ready))
          .catch(error => console.warn('[WebMCP] waitForToolsUntil failed:', error))
      } catch (error) {
        console.warn('[WebMCP] waitForToolsUntil failed:', error)
      }
    }
  },
  Layout() {
    return h(DefaultTheme.Layout, null, {
      'layout-top': () => h(TrailBackground)
    })
  },
  setup() {
    const route = useRoute()
    
    // Force hide aside on example pages
    onMounted(() => {
      hideAsideIfNeeded()
    })
    
    watch(() => route.path, () => {
      nextTick(() => {
        hideAsideIfNeeded()
      })
    })
    
    function hideAsideIfNeeded() {
      // Check if we're on an example page
      const isExamplePage = route.path.includes('/examples/')
      
      if (isExamplePage) {
        // Force hide ONLY the right aside (table of contents), not the left sidebar
        const rightAsideElements = document.querySelectorAll('.aside')
        rightAsideElements.forEach(el => {
          el.style.display = 'none'
          el.style.visibility = 'hidden'
          el.style.width = '0'
        })
        
        // Force full width on content
        const contentElements = document.querySelectorAll('.VPDoc .content, .VPContent .content, .content-container')
        contentElements.forEach(el => {
          el.style.maxWidth = '100%'
          el.style.width = '100%'
        })
        
        // Remove padding from doc
        const docElements = document.querySelectorAll('.VPDoc, .VPDoc.has-aside')
        docElements.forEach(el => {
          el.style.paddingRight = '0'
        })
      }
    }
  }
}