<template>
  <div class="progress" aria-hidden="true"></div>
</template>

<style scoped>
.progress {
  display: none;
}
@keyframes grow {
  from {
    transform: scaleX(0);
  }
  to {
    transform: scaleX(1);
  }
}
@supports (animation-timeline: scroll()) {
  @media (prefers-reduced-motion: no-preference) {
    .progress {
      display: block;
      position: fixed;
      top: 0;
      left: 0;
      width: 100%;
      height: 3px;
      z-index: 1000;
      background: var(--signal);
      transform-origin: left;
      pointer-events: none;
      animation: grow linear both;
      animation-timeline: scroll(root);
    }
  }
}
</style>
